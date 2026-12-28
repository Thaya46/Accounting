import { Download } from "lucide-react";
import type { Gstr3bFile } from "@/lib/accounting/gstr3b-file";
import { states } from "@/lib/accounting/gst-india";
import { dec, formatMoney } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

const inr = (v: string) => (dec(v).isZero() ? <span className="text-muted-foreground">—</span> : formatMoney(v, "INR", { decimals: true }));

function Figures({ head, rows }: { head: string[]; rows: { label: string; values: (string | null)[] }[] }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead>
          <TR>
            {head.map((h, i) => (
              <TH key={h} className={i ? "text-right" : "pl-0"}>
                {h}
              </TH>
            ))}
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.label}>
              <TD className="pl-0">{r.label}</TD>
              {r.values.map((v, i) => (
                <TD key={i} className="text-right tabular">
                  {v === null ? "" : inr(v)}
                </TD>
              ))}
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

/** The return as a file for the GST portal, with what it holds beyond the tables shown above. */
export function PortalFile({ file, href }: { file: Gstr3bFile; href: (tables?: "own") => string }) {
  const f = file.figures;
  return (
    <section className="rounded-lg border p-4">
      <h3 className="text-sm font-semibold">File for the GST portal</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Saves typing the return in. On gst.gov.in open Returns Dashboard, choose the period, then under GSTR-3B press Prepare Offline and upload the file. Check every figure there before you pay and
        file: nothing is final until you do. The late fee and the payment are worked out on the portal.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button asChild>
          <a href={href()} download>
            <Download /> Download GSTR-3B
          </a>
        </Button>
        <Button asChild variant="outline">
          <a href={href("own")} download>
            <Download /> Without the sales tables
          </a>
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        The portal fills 3.1(a) to (c) and 3.2 itself from your GSTR-1 and may not let them be changed. If it refuses the full file for that reason, use the one without the sales tables.
      </p>
      {file.notes.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
          {file.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-medium">See the sales and purchase figures in the file</summary>
        <div className="mt-3 grid gap-4">
          <Figures
            head={["Table 3.1", "Value", "IGST", "CGST", "SGST/UTGST", "Cess"]}
            rows={[
              { label: "(a) Taxable sales", values: [f.taxed.taxable, f.taxed.igst, f.taxed.cgst, f.taxed.sgst, f.taxed.cess] },
              { label: "(b) Exports and SEZ sales", values: [f.zeroRated.taxable, f.zeroRated.igst, null, null, null] },
              { label: "(c) Nil-rated and exempt sales", values: [f.exempt, null, null, null, null] },
              { label: "(d) Purchases under reverse charge", values: [f.reverseCharge.taxable, f.reverseCharge.igst, f.reverseCharge.cgst, f.reverseCharge.sgst, f.reverseCharge.cess] },
            ]}
          />
          <Figures
            head={["Table 3.2: to unregistered buyers in", "Value", "IGST"]}
            rows={f.unregistered.length ? f.unregistered.map((r) => ({ label: states[r.place] ?? r.place, values: [r.taxable, r.igst] })) : [{ label: "None", values: [null, null] }]}
          />
          <Figures head={["Table 5", "Other states", "Same state"]} rows={[{ label: "Purchases without GST: exempt, nil-rated or from composition dealers", values: [f.inward.inter, f.inward.intra] }]} />
        </div>
      </details>
    </section>
  );
}
