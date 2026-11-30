# src/entity

The TypeORM entities of your application, one file per table. The generator writes them here
(`npm run tenshi generate module|entity ...`). Import them with the alias `@entity/<Name>` and list them in the
`entities` of the module that owns them. The entities of the framework are in `tenshi/entity`.