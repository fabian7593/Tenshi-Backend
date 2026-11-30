# src/seeds

Scripts that load data your application needs (catalogs, demo data). Write them so they can run again
(upsert by a code, never blind inserts) and run them with `ts-node -r tsconfig-paths/register src/seeds/<File>.ts`.
The schema comes from the migrations, not from a seed.