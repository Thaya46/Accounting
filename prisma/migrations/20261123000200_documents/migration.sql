CREATE TABLE transaction_documents (
 id text PRIMARY KEY, "transactionId" text NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
 name text NOT NULL, digest text NOT NULL, data bytea NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(),
 UNIQUE ("transactionId",digest)
);
