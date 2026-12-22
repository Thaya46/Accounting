import { RegisterPage } from "@/components/reports/register-page";

export const metadata = { title: "Sales register" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ workspaceId }, sp] = await Promise.all([params, searchParams]);
  return <RegisterPage kind="sales" workspaceId={workspaceId} sp={sp} />;
}
