# src/modules

The modules of your application. A module is a folder with its routes, controllers, services, repositories,
DTOs and validations, declared with `defineModule` (see `tenshi/modules/defineModule.ts`).

Create one with the generator instead of by hand:

```
npm run tenshi generate -- --spec ./my-module.json
npm run tenshi generate -- --help
```

Then add it to `APP_MODULES` in `src/appModules.ts` (the generator does it for you). The modules that come with
Tenshi (users, roles, billing, ai...) are in `tenshi/builtin`, not here.