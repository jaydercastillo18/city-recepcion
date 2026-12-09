// ============================================================
// CITY RECEPCIÓN - Endpoint API: Descarga de Reporte Excel (.xlsx)
// GET /api/reports/[shipmentId]/excel
// ============================================================
import { NextRequest, NextResponse } from 'next/server';
import { fetchReportData } from '@/lib/reports/fetch-report-data';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ shipmentId: string }> }
) {
  try {
    const { shipmentId } = await params;

    const reportResult = await fetchReportData(shipmentId);
    if (!reportResult.success) {
      return new NextResponse(reportResult.error, {
        status: reportResult.status,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const { shipment } = reportResult.data;
    const { generateShipmentExcel } = await import('@/lib/reports/excel-generator');
    const excelBytes = generateShipmentExcel(reportResult.data);

    const safeNumber = shipment.shipment_number.replace(/[^a-zA-Z0-9-_]/g, '_');
    const isCompleted = shipment.status === 'completed';
    const filename = `Reporte_${isCompleted ? 'Final' : 'Parcial'}_${safeNumber}.xlsx`;

    return new NextResponse(Buffer.from(excelBytes), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error) {
    console.error('[API Excel Report Error]:', error);
    return new NextResponse('Error interno al generar el reporte Excel.', {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}
