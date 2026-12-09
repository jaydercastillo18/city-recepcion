import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { getCurrentUser } from '@/features/auth/actions';

export const metadata: Metadata = {
  title: 'Recepción | City Recepción',
  description: 'Recepción y control de mercadería.',
};
export const instant = false;

export default async function RecepcionLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const auth = await getCurrentUser();
  if (!auth) redirect('/login');
  if (auth.profile?.role === 'employee') redirect('/asistencia');
  return children;
}
