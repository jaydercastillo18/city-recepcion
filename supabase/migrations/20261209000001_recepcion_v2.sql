BEGIN;

ALTER TABLE public.shipments
  ALTER COLUMN total_expected_boxes TYPE numeric,
  ALTER COLUMN total_received_boxes TYPE numeric,
  ALTER COLUMN missing_boxes_at_finalization TYPE numeric,
  ADD COLUMN import_content_hash text;
ALTER TABLE public.shipment_items
  ALTER COLUMN expected_boxes TYPE numeric,
  ALTER COLUMN received_boxes TYPE numeric;
ALTER TABLE public.reception_events
  ALTER COLUMN quantity TYPE numeric,
  ALTER COLUMN previous_quantity TYPE numeric,
  ALTER COLUMN new_quantity TYPE numeric,
  ADD COLUMN request_id uuid,
  ADD COLUMN request_payload jsonb,
  ADD COLUMN reverses_event_id uuid;

CREATE UNIQUE INDEX reception_events_request_idx ON public.reception_events(user_id, request_id)
  WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX reception_events_reversal_idx ON public.reception_events(reverses_event_id)
  WHERE reverses_event_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE INDEX shipments_import_destination_date_idx ON public.shipments(lower(destination), shipment_date)
  WHERE source_file_sha256 IS NOT NULL;
CREATE INDEX shipments_recent_idx ON public.shipments(shipment_date DESC, created_at DESC, id);
CREATE INDEX shipments_status_recent_idx ON public.shipments(status, shipment_date DESC, created_at DESC, id);

CREATE OR REPLACE FUNCTION public.register_box_reception_v2(
  p_shipment_item_id  UUID,
  p_action            TEXT,     -- 'receive' | 'correction' | 'reset'
  p_quantity          NUMERIC,
  p_notes             TEXT,
  p_shipment_id       UUID,
  p_request_id        UUID,
  p_allow_excess      BOOLEAN DEFAULT false,
  p_expected_received NUMERIC DEFAULT NULL,
  p_reverses_event_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id          UUID;
  v_user_role        TEXT;
  v_item             public.shipment_items%ROWTYPE;
  v_shipment         public.shipments%ROWTYPE;
  v_prev_qty         NUMERIC;
  v_new_qty          NUMERIC;
  v_new_status       TEXT;
  v_event_id         UUID;
  v_existing         public.reception_events%ROWTYPE;
  v_payload          JSONB;
  v_reversal         public.reception_events%ROWTYPE;
BEGIN
  -- 1. Exigir usuario autenticado
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = 'P0001';
  END IF;

  -- 2. Obtener rol y validar permisos
  v_user_role := public.get_my_role();
  IF v_user_role IS NULL OR v_user_role NOT IN ('admin', 'warehouse') THEN
    RAISE EXCEPTION 'Sin permisos suficientes' USING ERRCODE = 'P0002';
  END IF;

  IF p_request_id IS NULL OR p_shipment_id IS NULL OR p_quantity IS NULL
    OR abs(p_quantity) > 2147483647 OR scale(trim_scale(p_quantity)) > 2
    OR length(p_notes) > 2000 THEN
    RAISE EXCEPTION 'Cantidad, envío o solicitud inválida.' USING ERRCODE = '22023';
  END IF;
  v_payload := jsonb_build_array(p_shipment_item_id, p_shipment_id, p_action,
    p_quantity, p_notes, p_allow_excess, p_expected_received, p_reverses_event_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('city-receive:' || v_user_id || ':' || p_request_id, 0));

  -- 3. Bloquear fila del item para escritura exclusiva
  SELECT * INTO v_item
  FROM public.shipment_items
  WHERE id = p_shipment_item_id AND shipment_id = p_shipment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item no encontrado: %', p_shipment_item_id USING ERRCODE = 'P0003';
  END IF;

  -- 4. Bloquear y verificar estado del envío
  SELECT * INTO v_shipment
  FROM public.shipments
  WHERE id = v_item.shipment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Envío no encontrado: %', v_item.shipment_id USING ERRCODE = 'P0004';
  END IF;

  SELECT * INTO v_existing FROM public.reception_events
    WHERE user_id = v_user_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'La solicitud ya se usó con otros datos.' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('success', true, 'event_id', v_existing.id,
      'item_id', v_item.id, 'previous_quantity', v_existing.previous_quantity,
      'new_quantity', v_item.received_boxes, 'status', v_item.status, 'updated_at', v_item.updated_at,
      'action', v_existing.action, 'delta', v_existing.quantity, 'reused', true);
  END IF;

  -- NO permitir registrar cajas si el envío es draft, completed o cancelled
  IF v_shipment.status != 'receiving' THEN
    RAISE EXCEPTION 'El envío no está en recepción activa (estado actual: %). Solo se permite registrar en envíos receiving.', v_shipment.status
      USING ERRCODE = 'P0005';
  END IF;

  v_prev_qty := v_item.received_boxes;

  IF p_expected_received IS NOT NULL AND p_expected_received <> v_prev_qty THEN
    RETURN jsonb_build_object('success', false, 'error', 'La cantidad cambió en otro dispositivo.',
      'code', 'STALE_QUANTITY', 'new_quantity', v_prev_qty, 'status', v_item.status, 'updated_at', v_item.updated_at);
  END IF;

  -- 5. Procesar acción y aplicar reglas de seguridad por rol
  CASE p_action
    WHEN 'receive' THEN
      IF p_quantity NOT IN (-2, -1, -0.5, 0.5, 1, 2) THEN
        RAISE EXCEPTION 'Cantidad de movimiento inválida.' USING ERRCODE = '22023';
      END IF;
      v_new_qty := v_prev_qty + p_quantity;
      IF p_quantity > 0 AND v_new_qty > v_item.expected_boxes AND p_allow_excess IS DISTINCT FROM true THEN
        RETURN jsonb_build_object('success', false, 'error', 'La cantidad supera las cajas pendientes.',
          'code', 'EXCESS_CONFIRMATION', 'new_quantity', v_prev_qty, 'status', v_item.status, 'updated_at', v_item.updated_at);
      END IF;

    WHEN 'receive_all' THEN
      IF v_prev_qty >= v_item.expected_boxes THEN
        RETURN jsonb_build_object('success', false, 'error', 'Ya no quedan cajas pendientes.',
          'code', 'STALE_QUANTITY', 'new_quantity', v_prev_qty, 'status', v_item.status, 'updated_at', v_item.updated_at);
      END IF;
      v_new_qty := v_item.expected_boxes;

    WHEN 'undo' THEN
      SELECT * INTO v_reversal FROM public.reception_events
        WHERE id = p_reverses_event_id AND shipment_item_id = v_item.id AND action = 'receive'
          AND quantity > 0 AND (user_id = v_user_id OR v_user_role = 'admin');
      IF NOT FOUND OR v_reversal.new_quantity <> v_prev_qty OR EXISTS (
        SELECT 1 FROM public.reception_events e
        WHERE e.reverses_event_id = p_reverses_event_id
          OR (e.shipment_item_id = v_item.id AND (e.created_at, e.id) > (v_reversal.created_at, v_reversal.id))
      ) THEN
        RAISE EXCEPTION 'El movimiento ya fue revertido, cambió la cantidad o no tienes permisos.' USING ERRCODE = '22023';
      END IF;
      v_new_qty := v_prev_qty - v_reversal.quantity;
      p_notes := 'Deshacer movimiento ' || v_reversal.id;

    WHEN 'correction' THEN
      -- Solo administradores pueden realizar corrección directa
      IF v_user_role != 'admin' THEN
        RAISE EXCEPTION 'Solo administradores pueden realizar correcciones de cantidad'
          USING ERRCODE = 'P0007';
      END IF;
      IF p_quantity < 0 THEN
        RAISE EXCEPTION 'La cantidad en corrección no puede ser negativa (recibido: %)', p_quantity
          USING ERRCODE = 'P0008';
      END IF;
      v_new_qty := p_quantity;

    WHEN 'reset' THEN
      -- Solo administradores pueden resetear un producto
      IF v_user_role != 'admin' THEN
        RAISE EXCEPTION 'Solo administradores pueden resetear productos a cero'
          USING ERRCODE = 'P0009';
      END IF;
      v_new_qty := 0;

    ELSE
      RAISE EXCEPTION 'Acción inválida: %. Las acciones permitidas son receive, correction o reset', p_action
        USING ERRCODE = 'P0010';
  END CASE;

  -- 6. Impedir cantidades finales negativas
  IF v_new_qty < 0 OR v_new_qty > 2147483647 THEN
    RAISE EXCEPTION 'La cantidad de cajas no puede ser negativa (resultado: %)', v_new_qty
      USING ERRCODE = 'P0011';
  END IF;

  -- 7. Recalcular status del item automáticamente
  v_new_status := CASE
    WHEN v_new_qty = 0                         THEN 'pending'
    WHEN v_new_qty < v_item.expected_boxes     THEN 'partial'
    WHEN v_new_qty = v_item.expected_boxes     THEN 'complete'
    ELSE                                            'excess'
  END;

  -- 8. Actualizar shipment_item
  UPDATE public.shipment_items
  SET
    received_boxes = v_new_qty,
    status         = v_new_status,
    updated_at     = NOW()
  WHERE id = p_shipment_item_id RETURNING * INTO v_item;

  -- 9. Recalcular total_received_boxes en el shipment
  UPDATE public.shipments
  SET
    total_received_boxes = (
      SELECT COALESCE(SUM(received_boxes), 0)
      FROM public.shipment_items
      WHERE shipment_id = v_item.shipment_id
    ),
    updated_at = NOW()
  WHERE id = v_item.shipment_id;

  -- 10. Insertar evento de auditoría obligatorio
  INSERT INTO public.reception_events (
    shipment_id,
    shipment_item_id,
    user_id,
    action,
    quantity,
    previous_quantity,
    new_quantity,
    notes, request_id, request_payload, reverses_event_id, created_at
  ) VALUES (
    v_item.shipment_id,
    p_shipment_item_id,
    v_user_id,
    CASE WHEN p_action IN ('receive_all', 'undo') THEN 'receive' ELSE p_action END,
    v_new_qty - v_prev_qty,
    v_prev_qty,
    v_new_qty,
    p_notes, p_request_id, v_payload, CASE WHEN p_action = 'undo' THEN p_reverses_event_id END, clock_timestamp()
  )
  RETURNING id INTO v_event_id;

  -- 11. Devolver respuesta estructurada
  RETURN jsonb_build_object(
    'success',           true,
    'event_id',          v_event_id,
    'item_id',           p_shipment_item_id,
    'previous_quantity', v_prev_qty,
    'new_quantity',      v_new_qty,
    'status',            v_new_status,
    'updated_at',        v_item.updated_at,
    'delta',             v_new_qty - v_prev_qty,
    'action',            CASE WHEN p_action IN ('receive_all', 'undo') THEN 'receive' ELSE p_action END
  );

EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object(
      'success', false,
      'error',   SQLERRM,
      'code',    SQLSTATE
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_box_reception_v2(uuid, text, numeric, text, uuid, uuid, boolean, numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_box_reception_v2(uuid, text, numeric, text, uuid, uuid, boolean, numeric, uuid) TO authenticated;

-- Compatibilidad de la firma anterior para clientes ya abiertos.
CREATE OR REPLACE FUNCTION public.register_box_reception(
  p_shipment_item_id uuid, p_action text, p_quantity integer, p_notes text DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE WHEN p_action NOT IN ('receive', 'correction', 'reset')
    OR (p_action = 'receive' AND p_quantity NOT IN (-1, 1))
    THEN jsonb_build_object('success', false, 'error', 'Acción o cantidad inválida.')
    ELSE public.register_box_reception_v2(p_shipment_item_id, p_action, p_quantity, p_notes,
    (SELECT shipment_id FROM public.shipment_items WHERE id = p_shipment_item_id),
    gen_random_uuid(), true) END;
$$;

CREATE OR REPLACE FUNCTION public.get_shipment_stats(p_shipment_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = 'P0001';
  END IF;

  SELECT jsonb_build_object(
    'total_expected',   COALESCE(SUM(expected_boxes), 0),
    'total_received',   COALESCE(SUM(received_boxes), 0),
    'total_pending',    COALESCE(SUM(CASE WHEN status = 'pending'  THEN 1 ELSE 0 END), 0),
    'total_partial',    COALESCE(SUM(CASE WHEN status = 'partial'  THEN 1 ELSE 0 END), 0),
    'total_complete',   COALESCE(SUM(CASE WHEN status = 'complete' THEN 1 ELSE 0 END), 0),
    'total_excess',     COALESCE(SUM(CASE WHEN status = 'excess'   THEN 1 ELSE 0 END), 0),
    'boxes_missing',    COALESCE(SUM(GREATEST(expected_boxes - received_boxes, 0)), 0),
    'boxes_excess',     COALESCE(SUM(GREATEST(received_boxes - expected_boxes, 0)), 0),
    'total_valid',     COALESCE(SUM(LEAST(received_boxes, expected_boxes)), 0),
    'item_count',       COUNT(*)
  )
  INTO v_result
  FROM public.shipment_items
  WHERE shipment_id = p_shipment_id;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_shipment_admin(
  p_shipment_id uuid, p_confirm_shortage boolean DEFAULT false, p_notes text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_user uuid := auth.uid();
  v_shipment public.shipments%ROWTYPE;
  v_missing numeric;
  v_count integer;
  v_name text;
BEGIN
  IF v_user IS NULL OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo los administradores pueden finalizar envíos.' USING ERRCODE = '42501';
  END IF;
  IF length(p_notes) > 2000 THEN
    RAISE EXCEPTION 'El motivo no puede superar 2000 caracteres.' USING ERRCODE = '22023';
  END IF;
  -- La recepción también bloquea el shipment antes de cambiar cantidades.
  SELECT * INTO v_shipment FROM public.shipments WHERE id = p_shipment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Envío no encontrado.' USING ERRCODE = 'P0002'; END IF;
  -- Reintentos no cambian quién cerró ni el snapshot del cierre.
  IF v_shipment.status = 'completed' THEN
    RETURN jsonb_build_object('success', true, 'already_finalized', true,
      'missing_boxes', v_shipment.missing_boxes_at_finalization,
      'with_shortage', v_shipment.finalized_with_shortage);
  END IF;
  IF v_shipment.status NOT IN ('receiving', 'draft') THEN
    RAISE EXCEPTION 'Este envío no puede finalizarse en su estado actual.';
  END IF;
  SELECT coalesce(sum(greatest(expected_boxes - received_boxes, 0)), 0), count(*)
    INTO v_missing, v_count FROM public.shipment_items WHERE shipment_id = p_shipment_id;
  IF v_count = 0 THEN RAISE EXCEPTION 'No se puede finalizar un envío sin productos.'; END IF;
  IF v_missing > 0 AND p_confirm_shortage IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Confirma expresamente que quieres finalizar con faltantes.' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(nullif(btrim(full_name), ''), v_user::text) INTO v_name
    FROM public.profiles WHERE id = v_user;
  UPDATE public.shipments SET status = 'completed', finalized_at = now(), finalized_by = v_user,
    finalized_by_name = v_name, finalized_with_shortage = v_missing > 0,
    missing_boxes_at_finalization = v_missing, finalization_notes = nullif(btrim(p_notes), '')
    WHERE id = p_shipment_id;
  -- No actualiza cantidades, estados de productos, eventos ni observaciones.
  RETURN jsonb_build_object('success', true, 'with_shortage', v_missing > 0, 'missing_boxes', v_missing);
END;
$$;

CREATE OR REPLACE FUNCTION public.import_shipment_excel(
  p_destination text,
  p_shipment_date date,
  p_shipment_number text,
  p_source_file_name text,
  p_source_file_sha256 text,
  p_import_rows integer,
  p_warnings jsonb,
  p_items jsonb,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_id uuid;
  v_base text := btrim(p_shipment_number);
  v_number text;
  v_suffix integer := 1;
  v_total numeric;
  v_count integer;
  v_existing public.shipments%ROWTYPE;
  v_hash text;
  v_content text;
BEGIN
  IF v_user IS NULL OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo los administradores pueden importar envíos.' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_destination IS NULL OR btrim(p_destination) = ''
    OR length(p_destination) > 120 OR v_base IS NULL OR v_base = '' OR length(v_base) > 120
    OR p_shipment_date IS NULL OR p_shipment_date NOT BETWEEN date '1900-01-01' AND date '2100-12-31'
    OR p_source_file_name IS NULL OR length(p_source_file_name) NOT BETWEEN 1 AND 255
    OR lower(p_source_file_name) !~ '\.(xlsx|xls|csv|pdf)$'
    OR p_source_file_sha256 IS NULL OR p_source_file_sha256 !~ '^[a-f0-9]{64}$'
    OR p_import_rows IS NULL OR p_import_rows NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'Datos del envío o del archivo inválidos.' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'La importación debe contener una lista de productos.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 5000
    OR jsonb_array_length(p_items) > p_import_rows OR pg_column_size(p_items) > 6000000
    OR (p_warnings IS NOT NULL AND (jsonb_typeof(p_warnings) <> 'array' OR pg_column_size(p_warnings) > 524288)) THEN
    RAISE EXCEPTION 'La importación supera los límites permitidos.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) AS t(item)
    WHERE jsonb_typeof(item) <> 'object'
      OR jsonb_typeof(item->'code_original') IS DISTINCT FROM 'string'
      OR length(item->>'code_original') > 120
      OR jsonb_typeof(item->'product_name') IS DISTINCT FROM 'string'
      OR btrim(item->>'product_name') = '' OR length(item->>'product_name') > 500
      OR (item ? 'supplier' AND jsonb_typeof(item->'supplier') NOT IN ('string', 'null'))
      OR length(coalesce(item->>'supplier', '')) > 200
      OR jsonb_typeof(item->'expected_boxes') IS DISTINCT FROM 'number'
      OR CASE WHEN jsonb_typeof(item->'expected_boxes') = 'number' THEN
        (item->>'expected_boxes')::numeric <= 0 OR scale(trim_scale((item->>'expected_boxes')::numeric)) > 2
        ELSE true END
  ) THEN
    RAISE EXCEPTION 'Hay productos sin nombre o cantidades/códigos inválidos.' USING ERRCODE = '22023';
  END IF;

  SELECT sum((item->>'expected_boxes')::numeric) INTO v_total
    FROM jsonb_array_elements(p_items) AS t(item);
  IF v_total > 2147483647 THEN
    RAISE EXCEPTION 'El total de cajas supera el límite del sistema.' USING ERRCODE = '22023';
  END IF;

  -- El mismo intento puede reintentarse tras una desconexión sin duplicar el envío.
  -- Otros intentos se deduplican por destino, fecha y contenido.
  v_hash := md5(jsonb_build_object('destination', btrim(p_destination), 'date', p_shipment_date,
    'number', v_base, 'file', p_source_file_name, 'sha256', p_source_file_sha256,
    'rows', p_import_rows, 'warnings', p_warnings, 'items', p_items)::text);
  PERFORM pg_advisory_xact_lock(hashtextextended('city-import:' || p_request_id::text, 0));
  SELECT * INTO v_existing FROM public.shipments WHERE import_request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.imported_by IS DISTINCT FROM v_user OR v_existing.import_payload_hash IS DISTINCT FROM v_hash THEN
      RAISE EXCEPTION 'Este intento de importación ya se usó con otros datos.' USING ERRCODE = '22023';
    END IF;
    SELECT count(*) INTO v_count FROM public.shipment_items WHERE shipment_id = v_existing.id;
    RETURN jsonb_build_object('shipment_id', v_existing.id, 'shipment_number', v_existing.shipment_number,
      'item_count', v_count, 'total_boxes', v_existing.total_expected_boxes, 'reused', true);
  END IF;

  SELECT md5(jsonb_agg(detail ORDER BY detail::text)::text) INTO v_content
  FROM (
    SELECT jsonb_build_array(coalesce(item->>'supplier', ''), item->>'code_original',
      item->>'product_name', trim_scale(sum((item->>'expected_boxes')::numeric))) AS detail
    FROM jsonb_array_elements(p_items) AS t(item)
    GROUP BY coalesce(item->>'supplier', ''), item->>'code_original', item->>'product_name'
  ) AS grouped;
  PERFORM pg_advisory_xact_lock(hashtextextended('city-import-content:' ||
    lower(btrim(p_destination)) || ':' || p_shipment_date::text, 0));
  IF EXISTS (SELECT 1 FROM public.shipments
    WHERE lower(destination) = lower(btrim(p_destination)) AND shipment_date = p_shipment_date
      AND source_file_sha256 IS NOT NULL
      AND (import_content_hash = v_content OR
        (import_content_hash IS NULL AND source_file_sha256 = p_source_file_sha256))) THEN
    RAISE EXCEPTION 'Ya existe una importación de esta mercadería para ese destino y fecha.' USING ERRCODE = '23505';
  END IF;

  LOOP
    v_number := CASE WHEN v_suffix = 1 THEN v_base ELSE v_base || '-' || lpad(v_suffix::text, greatest(2, length(v_suffix::text)), '0') END;
    -- ON CONFLICT evita sobrescribir y resuelve carreras con otras importaciones o creaciones manuales.
    INSERT INTO public.shipments(shipment_number, destination, shipment_date, status,
      total_expected_boxes, total_received_boxes, created_by, source_file_name, source_file_sha256,
      imported_at, imported_by, import_rows, import_warnings, import_request_id, import_payload_hash, import_content_hash)
    VALUES(v_number, btrim(p_destination), p_shipment_date, 'receiving', v_total, 0, v_user,
      p_source_file_name, p_source_file_sha256, now(), v_user, p_import_rows, p_warnings, p_request_id, v_hash, v_content)
    ON CONFLICT (shipment_number) DO NOTHING RETURNING id INTO v_id;
    EXIT WHEN v_id IS NOT NULL;
    v_suffix := v_suffix + 1;
    IF v_suffix > 9999 THEN RAISE EXCEPTION 'No se pudo generar un número de envío disponible.'; END IF;
  END LOOP;

  -- Agrupar SOLO en el payload actual y por la identidad completa, nunca por código aislado.
  INSERT INTO public.shipment_items(shipment_id, supplier, code_original, code_normalized,
    product_name, expected_boxes, received_boxes, status)
  SELECT v_id, nullif(coalesce(item->>'supplier', ''), ''), item->>'code_original',
    regexp_replace(upper(item->>'code_original'), '[[:space:]_./-]+', '', 'g'),
    item->>'product_name', sum((item->>'expected_boxes')::numeric), 0, 'pending'
  FROM jsonb_array_elements(p_items) AS t(item)
  GROUP BY coalesce(item->>'supplier', ''), item->>'code_original', item->>'product_name';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  -- Cualquier excepción revierte tanto shipment como items. No se captura ni oculta el error.
  RETURN jsonb_build_object('shipment_id', v_id, 'shipment_number', v_number,
    'item_count', v_count, 'total_boxes', v_total, 'reused', false);
END;
$$;

REVOKE ALL ON FUNCTION public.get_shipment_stats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shipment_stats(uuid) TO authenticated;

CREATE FUNCTION public.shipment_quantities(p_ids uuid[])
RETURNS TABLE(shipment_id uuid, valid_boxes numeric, missing_boxes numeric, excess_boxes numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.shipment_id, sum(least(i.received_boxes, i.expected_boxes)),
    sum(greatest(i.expected_boxes - i.received_boxes, 0)),
    sum(greatest(i.received_boxes - i.expected_boxes, 0))
  FROM public.shipment_items i
  WHERE i.shipment_id = ANY(p_ids) AND cardinality(p_ids) <= 100
  GROUP BY i.shipment_id;
$$;

CREATE FUNCTION public.shipment_history_page(
  p_page integer, p_query text DEFAULT '', p_status text DEFAULT '',
  p_date date DEFAULT NULL, p_destination text DEFAULT ''
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_count bigint;
  v_shipments jsonb;
  v_stats jsonb;
BEGIN
  IF public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo los administradores pueden consultar el historial.' USING ERRCODE = '42501';
  END IF;
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 OR length(v_query) > 120
    OR length(p_destination) > 120 OR p_status NOT IN ('', 'draft', 'receiving', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'Filtros del historial inválidos.' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object('totalExpected', coalesce(sum(total_expected_boxes), 0),
    'totalReceived', coalesce(sum(total_received_boxes), 0),
    'receiving', count(*) FILTER (WHERE status = 'receiving'),
    'completed', count(*) FILTER (WHERE status = 'completed'), 'total', count(*))
  INTO v_stats FROM public.shipments;

  WITH filtered AS NOT MATERIALIZED (
    SELECT s.* FROM public.shipments s
    WHERE (p_status = '' OR s.status = p_status)
      AND (p_date IS NULL OR s.shipment_date = p_date)
      AND (p_destination = '' OR strpos(lower(s.destination), lower(p_destination)) > 0)
      AND (v_query = '' OR strpos(lower(s.shipment_number || ' ' || s.destination || ' ' ||
        to_char(s.shipment_date, 'YYYY-MM-DD') || ' ' || to_char(s.shipment_date, 'DD/MM/YYYY') || ' ' ||
        to_char(s.shipment_date, 'DD') || ' ' ||
        (ARRAY['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'])[extract(month FROM s.shipment_date)::integer] ||
        ' ' || to_char(s.shipment_date, 'YYYY')), v_query) > 0)
  ), page AS MATERIALIZED (
    SELECT id, shipment_number, destination, shipment_date, status, total_expected_boxes, total_received_boxes,
      created_at, updated_at, created_by, source_file_name, finalized_with_shortage, missing_boxes_at_finalization
    FROM filtered ORDER BY shipment_date DESC, created_at DESC, id
    LIMIT 20 OFFSET (p_page - 1) * 20
  ), quantities AS (
    SELECT * FROM public.shipment_quantities(ARRAY(SELECT id FROM page))
  )
  SELECT (SELECT count(*) FROM filtered),
    (SELECT coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object(
      'valid_boxes', coalesce(q.valid_boxes, 0), 'missing_boxes', coalesce(q.missing_boxes, 0),
      'excess_boxes', coalesce(q.excess_boxes, 0))
      ORDER BY p.shipment_date DESC, p.created_at DESC, p.id), '[]')
      FROM page p LEFT JOIN quantities q ON q.shipment_id = p.id)
  INTO v_count, v_shipments;

  RETURN jsonb_build_object('shipments', v_shipments, 'count', v_count, 'stats', v_stats);
END;
$$;

REVOKE ALL ON FUNCTION public.shipment_quantities(uuid[]), public.shipment_history_page(integer,text,text,date,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shipment_quantities(uuid[]), public.shipment_history_page(integer,text,text,date,text) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public' AND tablename = 'shipment_items') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.shipment_items;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public' AND tablename = 'shipments') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.shipments;
    END IF;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
