import { Request, Response, 
         RequestHandler, RequestHandlerBuilder, 
         GenericRoutes,
         getUrlParam,
         FindManyOptions} from "@TenshiJS/modules/index";
import { UdcDTO, UdcController } from '@TenshiJS/builtin/udc';
import UdcListController from "@TenshiJS/builtin/udc/controllers/UdcListController";
import { UDC_TEXTS } from "@TenshiJS/builtin/udc/validations/UdcValidations";
import { IN_LANGUAGE, translationsBody } from "@TenshiJS/i18n/TranslationSchemas";
import type { JsonSchema } from "@TenshiJS/openapi/RouteRegistry";

/** What the platform writes of an option (POST add, PUT edit). */
const OPTION_FIELDS: Record<string, JsonSchema> = {
    name: { type: "string", minLength: 1, maxLength: UDC_TEXTS.name, description: "The name people see (the original: the one of who has no translation)" },
    translations: translationsBody(UDC_TEXTS),
    description: { type: ["string", "null"], maxLength: UDC_TEXTS.description, description: "What it is, for who edits the list" },
    father_code: { type: ["string", "null"], maxLength: 200, description: "The code of the option it is under, in another list" },
    value1: { type: ["string", "null"], maxLength: 300, description: "A value for the code of the application" },
    value2: { type: ["string", "null"], maxLength: 300, description: "Another value for the code of the application" },
    country_iso_code: { type: ["string", "null"], maxLength: 3 },
    metadata: { type: ["object", "null"], description: "More data for the code of the application, at most 10000 characters of JSON" },
    position: { type: "integer", description: "Its place in the list (PUT /udc/order moves them all at once)" },
};

/**
 * The simple lists of the application (module udc, role module UNIT_DYNAMIC_CENTRAL).
 *
 *   GET /udc/lists            every list with its name, its options and whether a form uses it     (unit_dynamic_central.get_all)
 *   GET /udc/options?type=    the options of a list that a field uses, for the form that has it    (any session)
 *   PUT /udc/order            { type, ids }: the order people see them in                          (unit_dynamic_central.update)
 *
 * The type of a row must be one of GET /udc/types (the types of the modules that are on and
 * UDC.TYPES of the configuration); metadata is an optional JSON object.
 */
class UdcRoutes extends GenericRoutes{
    constructor() {
        super(new UdcController(), "/udc");
    }

    protected initializeRoutes() {
        const lists = new UdcListController();
        const base = this.getRouterName();
        const handler = (req: Request, res: Response, method: string) =>
            new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole("UNIT_DYNAMIC_CENTRAL").build();

        this.router.get(`${base}/lists`, (req: Request, res: Response) => lists.lists(handler(req, res, "getUdcLists")));
        this.router.get(`${base}/options`, (req: Request, res: Response) =>
            lists.options(new RequestHandlerBuilder(res, req).setMethod("getUdcOptions").build()));
        this.router.put(`${base}/order`, (req: Request, res: Response) => lists.order(handler(req, res, "orderUdc")));
        this.describe("get", `${base}/lists`, {
            summary: "Every list of options, the ones a form uses first",
            response: { type: "array", items: { type: "object", required: ["type", "name", "description", "items", "used"], properties: {
                type: { type: "string" }, name: { type: "string", description: IN_LANGUAGE }, description: { type: ["string", "null"], description: IN_LANGUAGE },
                items: { type: "integer", description: "How many options it has now" }, used: { type: "boolean", description: "false: no field of the application uses it" },
            } } },
            responseExample: [{ type: "PET_KIND", name: "Kinds of pet", description: null, items: 3, used: true }],
        });
        this.describe("get", `${base}/options`, {
            summary: "The options of a list, for the form that has it (any session)",
            description: "Only a list that a field uses (x-list in the contract); another one answers 404. An option with is_active false was removed: " +
                "a form does not offer it, and a row that has it still shows its name.",
            query: { type: { type: "string", description: "The type of the list (the x-list of the field)" } },
            response: { type: "array", items: { type: "object", required: ["code", "name", "is_active"], properties: {
                code: { type: "string", description: "What the row keeps" }, name: { type: "string", description: IN_LANGUAGE }, is_active: { type: "boolean" },
            } } },
            responseExample: [{ code: "PET_KIND_DOG", name: "Dog", is_active: true }],
        });
        this.describe("put", `${base}/order`, {
            summary: "Put the options of a list in order",
            body: { type: "object", required: ["type", "ids"], properties: { type: { type: "string" }, ids: { type: "array", items: { type: "integer" }, maxItems: 1000 } } },
            example: { type: "PET_KIND", ids: [2, 1, 3] },
        });
        this.describe("post", `${base}/add`, {
            summary: "Add an option to a list",
            description: "Without code (what a screen sends), one is made from the type and the name, and an option that was removed with that name comes back.",
            body: { type: "object", required: ["name"], properties: {
                type: { type: ["string", "null"], maxLength: 100, description: "The list (GET /udc/lists)" },
                code: { type: "string", maxLength: 100, description: "What the rows keep: it never changes. Leave it out and Tenshi makes it" }, ...OPTION_FIELDS,
            } },
            example: { type: "PET_KIND", name: "Dog", translations: { es: { name: "Perro" } } },
        });

        this.router.get(`${this.getRouterName()}/types`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setMethod("getUdcTypes")
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    .build();

            (this.getController() as UdcController).types(requestHandler);
        });

        this.router.get(`${this.getRouterName()}/get`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("getUdcById")
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getById(requestHandler);
        });
        
        this.router.get(`${this.getRouterName()}/get_all`, async (req: Request, res: Response) => {
        
            const type : string | null = getUrlParam("type", req) || null;
            const code : string | null = getUrlParam("code", req) || null;
            const id : string | null = getUrlParam("id", req) || null;
            const father_code : string | null = getUrlParam("father_code", req) || null;
            
            const options: FindManyOptions = {};
            if(type != null){
                options.where = { ...options.where, type: type};
                // One list: in the order people see its options
                options.order = { position: "ASC", id: "ASC" };
            }

            if(code != null){
                options.where = { ...options.where, code: code};
            }

            if(id != null){
                options.where = { ...options.where, id: id};
            }

            if(father_code != null){
                options.where = { ...options.where, father_code: father_code};
            }

            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("getUdcs")
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    .isLogicalDelete()
                                    .setFilters(options)
                                    .build();
        
            this.getController().getAll(requestHandler);
        });
        
        this.router.post(`${this.getRouterName()}/add`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("insertUdc")
                                    .setRequiredFiles([req.body.name], ["name"])
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    .build();
        
            this.getController().insert(requestHandler);
        });


        this.router.put(`${this.getRouterName()}/edit`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("updateUdc")
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    // A deleted unit is not found (before 2.0 it could still be edited)
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().update(requestHandler);
        });
        
        this.router.delete(`${this.getRouterName()}/delete`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("deleteUdc")
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    .isLogicalDelete()
                                    .setDynamicRoleValidationByEntityField([
                                        ["d4218228-306b-4aba-a282-6702242c2107", "user_id"]
                                    ])
                                    .build();
        
            this.getController().delete(requestHandler);
        });


        // ************************************************************
        //                          BULK Routers
        // ************************************************************
        this.router.post(`${this.getRouterName()}/add_multiple`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("insertMultipleUdc")
                                    .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                                    .build();
        
            this.getController().insertMultiple(requestHandler);
        });

        this.router.patch(`${this.getRouterName()}/edit_multiple`, async (req: Request, res: Response) => {

            const requestHandler = new RequestHandlerBuilder(res, req)
                .setAdapter(new UdcDTO(req))
                .setMethod('updateMultipleUdc')
                .isValidateRole('UNIT_DYNAMIC_CENTRAL')
                .build();
        
            this.getController().updateMultiple(requestHandler);
            }
        );

        this.router.patch(`${this.getRouterName()}/edit_multiple_by_ids`,async (req: Request, res: Response) => {
              // require that `ids` array exists in body

              const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setAdapter(new UdcDTO(req))
                .setMethod('editMultipleByIds')
                .setRequiredFiles([req.body.ids], ["ids"])       // ensure `ids` is present
                .isValidateRole('UNIT_DYNAMIC_CENTRAL') // role validation
                .build();
      
              // dispatch to controller
              this.getController().updateMultipleByIds(requestHandler);
            }
          );
  

        this.router.post(`${this.getRouterName()}/delete_multiple`,async (req: Request, res: Response) => {
              // we expect { ids: [1,2,3] }
              const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setAdapter(new UdcDTO(req))
                .setMethod("deleteMultipleUdc")
                .isValidateRole("UNIT_DYNAMIC_CENTRAL")
                .isLogicalDelete()  
                .build();
          
              this.getController().deleteMultiple(requestHandler);
            }
        );


    }
}
export default UdcRoutes;
