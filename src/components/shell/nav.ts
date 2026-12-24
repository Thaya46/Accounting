import {
  Banknote,
  BellRing,
  HandCoins,
  Landmark,
  CalendarCheck,
  WalletCards,
  Activity,
  ArrowDownUp,
  BarChart3,
  BookOpen,
  Boxes,
  Building2,
  CheckCheck,
  ClipboardList,
  FileInput,
  FileOutput,
  FileSpreadsheet,
  FolderKanban,
  FolderTree,
  LayoutDashboard,
  ListChecks,
  Mail,
  PlugZap,
  PlusCircle,
  ReceiptText,
  ScrollText,
  Settings,
  Sparkles,
  Target,
  Users,
  Contact,
  ScanBarcode,
  type LucideIcon,
  Coins,
  ShieldAlert,
  Wrench,
  CalendarDays,
  CircleHelp,
  FileText,
  Rocket,
  IdCard,
  Receipt,
  TriangleAlert,
} from "lucide-react";
import { ALL_PERMISSIONS, type PermissionKey } from "@/lib/permissions";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown when the user has ANY of these permissions (none = everyone). */
  anyOf?: PermissionKey[];
  /** Only for people who are linked to an employee record. */
  employee?: boolean;
  exact?: boolean;
};

/** Section colour, from the --tone-* tokens in globals.css. */
export type NavTone = "blue" | "amber" | "teal" | "violet" | "pink" | "slate";

export type NavSection = { title: string; tone: NavTone; items: NavItem[] };

/** Workspace navigation. Paths are relative to /w/[workspaceId]. Visibility mirrors server checks. */
export const WORKSPACE_NAV: NavSection[] = [
  {
    title: "Overview",
    tone: "blue",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, anyOf: ALL_PERMISSIONS },
      { href: "/setup", label: "Set up", icon: Rocket, anyOf: ["SETTINGS_MANAGE"] },
      { href: "/help", label: "Help", icon: CircleHelp },
    ],
  },
  {
    title: "My work",
    tone: "pink",
    items: [
      { href: "/me", label: "My page", icon: IdCard, employee: true, exact: true },
      { href: "/me/payslips", label: "My payslips", icon: FileText, employee: true },
      { href: "/me/leave", label: "My leave", icon: CalendarDays, employee: true },
      { href: "/me/claims", label: "My expense claims", icon: Receipt, employee: true },
    ],
  },
  {
    title: "Record",
    tone: "amber",
    items: [
      { href: "/entry", label: "AI & Voice Entry", icon: Sparkles, anyOf: ["TRANSACTION_CREATE"] },
      { href: "/transactions/new", label: "Manual Entry", icon: PlusCircle, anyOf: ["TRANSACTION_CREATE"], exact: true },
      { href: "/pos", label: "Point of sale", icon: ScanBarcode, anyOf: ["TRANSACTION_CREATE"] },
    ],
  },
  {
    title: "Transactions",
    tone: "teal",
    items: [
      { href: "/daybook", label: "Day Book (Tally)", icon: BookOpen, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/transactions", label: "All Transactions", icon: ArrowDownUp, anyOf: ["TRANSACTION_VIEW"], exact: true },
      { href: "/transactions/mine", label: "My Transactions", icon: ListChecks, anyOf: ALL_PERMISSIONS, exact: true },
      { href: "/approvals", label: "Approvals", icon: CheckCheck, anyOf: ["TRANSACTION_APPROVE"] },
    ],
  },
  {
    title: "Accounting",
    tone: "violet",
    items: [
      { href: "/gst", label: "Indian GST exports", icon: FileSpreadsheet, anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"] },
      { href: "/tds", label: "TDS and TCS", icon: Landmark, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/payroll", label: "Payroll", icon: WalletCards, anyOf: ["PAYROLL_MANAGE"] },
      { href: "/year-end", label: "Year-end closing", icon: CalendarCheck, anyOf: ["SETTINGS_MANAGE", "TRANSACTION_POST", "REPORTS_VIEW"] },
      { href: "/assets", label: "Fixed assets", icon: Wrench, anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE"] },
      { href: "/dimensions", label: "Projects and cost centres", icon: FolderKanban, anyOf: ["REPORTS_VIEW"] },
      { href: "/planning", label: "Budgets and schedules", icon: Target, anyOf: ["REPORTS_VIEW"] },
      { href: "/billing", label: "Invoices and bills", icon: ReceiptText, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/supplier-payments", label: "Supplier payments", icon: HandCoins, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/claims", label: "Expense claims", icon: Receipt, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/cheques", label: "Cheques", icon: Banknote, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/banking", label: "Bank statements", icon: Building2, anyOf: ["ACCOUNTS_MANAGE"] },
      { href: "/forex", label: "Forex revaluation", icon: Coins, anyOf: ["TRANSACTION_POST", "REPORTS_VIEW"] },
      { href: "/collections", label: "Collections", icon: BellRing, anyOf: ["REPORTS_VIEW"] },
      { href: "/orders", label: "Quotes and orders", icon: ScrollText, anyOf: ["TRANSACTION_VIEW"] },
      { href: "/inventory", label: "Inventory", icon: Boxes, anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"] },
      { href: "/accounts", label: "Chart of Accounts", icon: FolderTree, anyOf: ["ACCOUNTS_MANAGE", "REPORTS_VIEW"] },
      { href: "/categories", label: "Categories", icon: ClipboardList, anyOf: ["ACCOUNTS_MANAGE"] },
      { href: "/contacts", label: "Customers & Vendors", icon: Contact, anyOf: ["ACCOUNTS_MANAGE"] },
      { href: "/reports", label: "Reports", icon: BarChart3, anyOf: ["REPORTS_VIEW"] },
    ],
  },
  {
    title: "Data",
    tone: "pink",
    items: [
      { href: "/export", label: "Export Center", icon: FileOutput, anyOf: ["DATA_EXPORT"] },
      { href: "/import", label: "Import", icon: FileInput, anyOf: ["DATA_IMPORT"] },
      { href: "/integrations", label: "Integrations", icon: PlugZap, anyOf: ["SETTINGS_MANAGE"] },
    ],
  },
  {
    title: "Administration",
    tone: "slate",
    items: [
      { href: "/users", label: "Users & Roles", icon: Users, anyOf: ["USERS_MANAGE"] },
      { href: "/audit", label: "Audit Log", icon: ScrollText, anyOf: ["AUDIT_VIEW"] },
      { href: "/settings", label: "Workspace Settings", icon: Settings, anyOf: ["SETTINGS_MANAGE"] },
    ],
  },
];

/** Super Admin navigation (absolute paths). */
export const ADMIN_NAV: NavSection[] = [
  {
    title: "Platform",
    tone: "blue",
    items: [
      { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
      { href: "/admin/workspaces", label: "Workspaces", icon: Building2 },
      { href: "/admin/activity", label: "Activity Log", icon: Activity },
      { href: "/admin/problems", label: "Problems", icon: TriangleAlert },
    ],
  },
  {
    title: "Configuration",
    tone: "teal",
    items: [
      { href: "/admin/integrations", label: "Export Integrations", icon: PlugZap },
      { href: "/admin/settings", label: "Platform Settings", icon: Settings },
      { href: "/admin/bot-protection", label: "Bot Protection", icon: ShieldAlert },
      { href: "/admin/outbox", label: "Email Outbox", icon: Mail },
      { href: "/admin/docs", label: "API Reference", icon: BookOpen },
    ],
  },
];
