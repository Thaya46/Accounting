CREATE TABLE monthly_budgets (
 "accountId" text NOT NULL REFERENCES accounts(id), month date NOT NULL, amount numeric(18,2) NOT NULL CHECK(amount>=0),
 PRIMARY KEY ("accountId",month)
);
CREATE TABLE monthly_schedules (
 id text PRIMARY KEY, "workspaceId" text NOT NULL REFERENCES workspaces(id), name text NOT NULL,
 "debitId" text NOT NULL REFERENCES accounts(id), "creditId" text NOT NULL REFERENCES accounts(id),
 amount numeric(18,2) NOT NULL CHECK(amount>0), "firstDate" date NOT NULL, occurrences integer NOT NULL CHECK(occurrences BETWEEN 1 AND 600),
 generated integer NOT NULL DEFAULT 0 CHECK(generated>=0 AND generated<=occurrences), CHECK("debitId"<>"creditId")
);
CREATE INDEX monthly_schedules_workspace ON monthly_schedules("workspaceId");
