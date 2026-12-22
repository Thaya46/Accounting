import { RegisterPage } from "@/components/reports/register-page";

export const metadata = { title: "Purchase register" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ workspaceId }, sp] = await Promise.all([params, searchParams]);
  return <RegisterPage kind="purchase" workspaceId={workspaceId} sp={sp} />;
}
