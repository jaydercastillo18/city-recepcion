// ============================================================
// CITY RECEPCIÓN - Layout de la sección de recepción
// ============================================================
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { getCurrentUser } from '@/features/auth/actions';
import AppHeader from '@/components/layout/app-header';

export const metadata: Metadata = {
  title: 'Recepción | City Recepción',
  description: 'Panel de recepción y control de mercadería.',
};

export const instant = false;

export default async function RecepcionLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  const auth = await getCurrentUser();
  if (!auth) redirect('/login');
  const { user, profile } = auth;
  if (profile?.role === 'employee') redirect('/asistencia');

  return (
    <div className="min-h-dvh flex flex-col">
      <AppHeader
        userEmail={user.email ?? ''}
        userName={profile?.full_name ?? user.email ?? ''}
        userRole={(profile?.role as 'admin' | 'warehouse') ?? 'warehouse'}
      />
      <main className="flex-1 container mx-auto max-w-4xl px-4 py-6 pb-20">
        {children}
      </main>
    </div>
  );
}
