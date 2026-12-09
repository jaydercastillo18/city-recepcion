BEGIN;

CREATE TABLE public.reception_catalog_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  product_count integer NOT NULL DEFAULT 0,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.reception_catalog_state DEFAULT VALUES;

CREATE TABLE public.reception_catalog_products (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 500)
);

CREATE TABLE public.reception_catalog_codes (
  product_id text NOT NULL REFERENCES public.reception_catalog_products(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (length(code) BETWEEN 1 AND 160),
  barcode boolean NOT NULL,
  normalized text GENERATED ALWAYS AS (regexp_replace(code, '[[:space:]_./-]+', '', 'g')) STORED,
  zero_key text GENERATED ALWAYS AS (
    CASE WHEN code ~ '^[0-9]+$' THEN regexp_replace(code, '^0+(?=[0-9])', '') END
  ) STORED,
  PRIMARY KEY (product_id, code, barcode)
);
CREATE INDEX reception_catalog_literal_idx ON public.reception_catalog_codes(code);
CREATE INDEX reception_catalog_normalized_idx ON public.reception_catalog_codes(normalized);
CREATE INDEX reception_catalog_zero_idx ON public.reception_catalog_codes(zero_key) WHERE zero_key IS NOT NULL;

CREATE TABLE public.reception_verified_codes (
  normalized text PRIMARY KEY CHECK (length(normalized) BETWEEN 1 AND 160),
  display_code text NOT NULL,
  product_id text,
  item_code text NOT NULL,
  item_name text NOT NULL,
  item_supplier text NOT NULL,
  is_box boolean NOT NULL,
  verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reception_verified_product_idx ON public.reception_verified_codes(product_id);
CREATE INDEX reception_verified_item_idx ON public.reception_verified_codes(item_code, item_name, item_supplier) WHERE product_id IS NULL;

ALTER TABLE public.reception_catalog_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reception_catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reception_catalog_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reception_verified_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reception_catalog_state, public.reception_catalog_products,
  public.reception_catalog_codes, public.reception_verified_codes FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.replace_reception_catalog(p_products jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NULL OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo administradores pueden cargar el catálogo.' USING ERRCODE = '42501';
  END IF;
  IF p_products IS NULL OR jsonb_typeof(p_products) <> 'array' OR pg_column_size(p_products) > 5242880 THEN
    RAISE EXCEPTION 'Catálogo inválido.' USING ERRCODE = '22023';
  END IF;
  v_count := jsonb_array_length(p_products);
  IF v_count NOT BETWEEN 1 AND 20000 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_products) p
    WHERE jsonb_typeof(p->'id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p->'barcode') IS DISTINCT FROM 'string'
      OR length(p->>'barcode') > 160
      OR CASE WHEN jsonb_typeof(p->'codes') = 'array' THEN jsonb_array_length(p->'codes') > 100 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p->'codes') c
        WHERE jsonb_typeof(c) <> 'string' OR length(btrim(c #>> '{}')) NOT BETWEEN 1 AND 160
      ) ELSE true END
  ) THEN
    RAISE EXCEPTION 'Productos o códigos inválidos.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.reception_catalog_state FOR UPDATE;
  DELETE FROM public.reception_catalog_products;
  INSERT INTO public.reception_catalog_products(id, name)
    SELECT p->>'id', p->>'name' FROM jsonb_array_elements(p_products) p;
  INSERT INTO public.reception_catalog_codes(product_id, code, barcode)
    SELECT p->>'id', upper(btrim(c)), false
      FROM jsonb_array_elements(p_products) p CROSS JOIN LATERAL jsonb_array_elements_text(p->'codes') c
    UNION ALL
    SELECT p->>'id', upper(btrim(p->>'barcode')), true FROM jsonb_array_elements(p_products) p WHERE btrim(p->>'barcode') <> ''
    ON CONFLICT DO NOTHING;
  UPDATE public.reception_catalog_state SET revision = gen_random_uuid(), product_count = v_count,
    updated_by = auth.uid(), updated_at = now();
  RETURN v_count;
END;
$$;

CREATE FUNCTION public.reception_catalog_revision()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT revision FROM public.reception_catalog_state WHERE auth.uid() IS NOT NULL
    AND public.get_my_role() IN ('admin', 'warehouse');
$$;

CREATE FUNCTION public.match_reception_catalog(p_codes text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo administradores pueden comparar el catálogo.' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_codes) > 10000 THEN RAISE EXCEPTION 'Demasiados códigos.' USING ERRCODE = '22023'; END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(CASE
      WHEN direct.n > 1 OR (direct.n = 0 AND zero_matches.n > 1) THEN 'ambiguous'
      WHEN direct.n = 1 THEN 'exact'
      WHEN zero_matches.n = 1 THEN 'leadingZero'
      ELSE 'unknown' END ORDER BY input.position), '[]'::jsonb)
    FROM unnest(p_codes) WITH ORDINALITY input(code, position)
    CROSS JOIN LATERAL (
      SELECT count(DISTINCT product_id) AS n FROM public.reception_catalog_codes WHERE code = upper(btrim(input.code))
    ) direct
    CROSS JOIN LATERAL (
      SELECT count(DISTINCT product_id) AS n FROM public.reception_catalog_codes
      WHERE direct.n = 0 AND zero_key = CASE WHEN btrim(input.code) ~ '^[0-9]+$'
        THEN regexp_replace(btrim(input.code), '^0+(?=[0-9])', '') END
    ) zero_matches
  );
END;
$$;

CREATE FUNCTION public.reception_catalog_projection(p_shipment_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR coalesce(public.get_my_role(), '') NOT IN ('admin', 'warehouse') THEN
    RAISE EXCEPTION 'Sin acceso a la recepción.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shipments WHERE id = p_shipment_id) THEN
    RAISE EXCEPTION 'No se encontró la remesa.' USING ERRCODE = 'P0002';
  END IF;
  RETURN (
    WITH items AS MATERIALIZED (
      SELECT id, upper(btrim(code_original)) AS code, code_normalized AS normalized, product_name, coalesce(supplier, '') AS supplier
      FROM public.shipment_items WHERE shipment_id = p_shipment_id AND expected_boxes > 0
    ), exact AS MATERIALIZED (
      SELECT DISTINCT i.id, c.product_id FROM items i JOIN public.reception_catalog_codes c USING (code)
    ), candidates AS MATERIALIZED (
      SELECT id, product_id, false AS zero_candidate FROM exact
      UNION
      SELECT i.id, c.product_id, true FROM items i JOIN public.reception_catalog_codes c ON c.zero_key =
        CASE WHEN i.code ~ '^[0-9]+$' THEN regexp_replace(i.code, '^0+(?=[0-9])', '') END
      WHERE NOT EXISTS (SELECT 1 FROM exact e WHERE e.id = i.id)
    ), aliases AS (
      SELECT c.normalized AS code, m.id AS item_id,
        CASE WHEN m.zero_candidate OR c.barcode THEN 'review' ELSE 'catalog' END AS kind,
        (SELECT count(DISTINCT cc.product_id) > 1 FROM public.reception_catalog_codes cc WHERE cc.normalized = c.normalized)
        OR (SELECT count(*) > 1 FROM candidates x WHERE x.id = m.id) AS ambiguous
      FROM candidates m JOIN public.reception_catalog_codes c USING (product_id)
      UNION
      SELECT i.normalized, i.id, 'review', count(*) > 1
      FROM items i JOIN candidates m ON m.id = i.id AND m.zero_candidate
      GROUP BY i.normalized, i.id
      UNION
      SELECT i.normalized, i.id, 'review',
        count(DISTINCT c.product_id) > 1 OR bool_or(NOT EXISTS (SELECT 1 FROM exact e WHERE e.id = i.id AND e.product_id = c.product_id))
      FROM items i JOIN public.reception_catalog_codes c ON c.normalized = i.normalized
      GROUP BY i.normalized, i.id
      HAVING bool_or(c.barcode) OR count(DISTINCT c.product_id) > 1
        OR bool_or(NOT EXISTS (SELECT 1 FROM exact e WHERE e.id = i.id AND e.product_id = c.product_id))
      UNION
      SELECT v.normalized, i.id, CASE WHEN v.is_box THEN 'box' ELSE 'review' END, false
      FROM items i JOIN public.reception_verified_codes v
        ON (v.product_id IS NULL AND v.item_code = i.code AND v.item_name = i.product_name AND v.item_supplier = i.supplier)
        OR (v.product_id IS NOT NULL AND EXISTS (SELECT 1 FROM exact e WHERE e.id = i.id AND e.product_id = v.product_id)
          AND (SELECT count(*) FROM exact e WHERE e.id = i.id) = 1)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.reception_catalog_codes c WHERE c.normalized = v.normalized
          AND (v.product_id IS DISTINCT FROM c.product_id OR (v.is_box AND c.barcode))
      )
    )
    SELECT jsonb_build_object('revision', revision, 'aliases',
      (SELECT coalesce(jsonb_agg(a ORDER BY a.code, a.item_id, a.kind), '[]'::jsonb) FROM aliases a WHERE a.code <> ''))
    FROM public.reception_catalog_state
  );
END;
$$;

CREATE FUNCTION public.verify_reception_code(p_shipment_id uuid, p_item_id uuid, p_code text, p_is_box boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_item public.shipment_items%ROWTYPE;
  v_code text := upper(btrim(p_code));
  v_key text := regexp_replace(v_code, '[[:space:]_./-]+', '', 'g');
  v_product text;
  v_link public.reception_verified_codes%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR public.get_my_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo administradores pueden verificar un código.' USING ERRCODE = '42501';
  END IF;
  IF v_key IS NULL OR length(v_key) NOT BETWEEN 1 AND 160 OR length(v_code) > 160
    OR v_code ~ '[[:cntrl:]]' OR p_is_box IS NULL THEN
    RAISE EXCEPTION 'El código ingresado no es válido.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_item FROM public.shipment_items WHERE id = p_item_id AND shipment_id = p_shipment_id AND expected_boxes > 0;
  IF NOT FOUND THEN RAISE EXCEPTION 'El producto no pertenece a la remesa.' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.reception_catalog_state FOR UPDATE;
  SELECT CASE WHEN count(DISTINCT product_id) = 1 THEN min(product_id) END INTO v_product
    FROM public.reception_catalog_codes WHERE code = upper(btrim(v_item.code_original));
  IF EXISTS (
    SELECT 1 FROM public.reception_catalog_codes c WHERE c.normalized = v_key
      AND (c.product_id IS DISTINCT FROM v_product OR (p_is_box AND c.barcode))
  ) OR EXISTS (
    SELECT 1 FROM public.shipment_items i WHERE i.shipment_id = p_shipment_id AND i.id <> p_item_id AND i.code_normalized = v_key
  ) THEN
    RAISE EXCEPTION 'El código ya identifica otro producto o figura como código de barras de unidad desconocida.' USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_link FROM public.reception_verified_codes WHERE normalized = v_key;
  IF FOUND THEN
    IF v_link.is_box IS DISTINCT FROM p_is_box OR v_link.product_id IS DISTINCT FROM v_product
      OR (v_product IS NULL AND (v_link.item_code, v_link.item_name, v_link.item_supplier)
        IS DISTINCT FROM (upper(btrim(v_item.code_original)), v_item.product_name, coalesce(v_item.supplier, ''))) THEN
      RAISE EXCEPTION 'El código ya tiene otra asociación verificada.' USING ERRCODE = '23505';
    END IF;
    RETURN;
  END IF;
  INSERT INTO public.reception_verified_codes(normalized, display_code, product_id, item_code, item_name, item_supplier, is_box, verified_by)
    VALUES(v_key, v_code, v_product, upper(btrim(v_item.code_original)), v_item.product_name,
      coalesce(v_item.supplier, ''), p_is_box, auth.uid());
  UPDATE public.reception_catalog_state SET revision = gen_random_uuid(), updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.replace_reception_catalog(jsonb), public.reception_catalog_revision(),
  public.match_reception_catalog(text[]), public.reception_catalog_projection(uuid),
  public.verify_reception_code(uuid, uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_reception_catalog(jsonb), public.reception_catalog_revision(),
  public.match_reception_catalog(text[]), public.reception_catalog_projection(uuid),
  public.verify_reception_code(uuid, uuid, text, boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
