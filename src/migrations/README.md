# src/migrations

The migrations of your application, in one folder per module: `src/migrations/<module>/<timestamp>-<Name>.ts`.
The generator writes the migration of each module it creates; `npm run migration:generate -- Name` and
`npm run migration:create -- Name` write new ones. Never rename or delete a migration that was already run: the
databases record it by name. The migrations of the framework are in `tenshi/migrations`.