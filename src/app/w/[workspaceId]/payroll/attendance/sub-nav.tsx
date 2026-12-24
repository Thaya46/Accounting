import Link from "next/link";
import { cn } from "@/lib/utils";

const VIEWS = [
  { key: "SHEET", label: "Month sheet", path: "" },
  { key: "REQUESTS", label: "Leave requests", path: "/requests" },
  { key: "LEAVE", label: "Leave balances", path: "/leave" },
  { key: "SETUP", label: "Holidays and kinds of leave", path: "/setup" },
] as const;

export function AttendanceNav({ workspaceId, current }: { workspaceId: string; current: (typeof VIEWS)[number]["key"] }) {
  return (
    <nav aria-label="Attendance" className="mb-6 flex flex-wrap gap-x-5 gap-y-1 border-b text-sm">
      {VIEWS.map((v) => (
        <Link
          key={v.key}
          href={`/w/${workspaceId}/payroll/attendance${v.path}`}
          aria-current={v.key === current ? "page" : undefined}
          className={cn("-mb-px border-b-2 py-2", v.key === current ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {v.label}
        </Link>
      ))}
    </nav>
  );
}
