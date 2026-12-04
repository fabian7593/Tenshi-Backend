import { Request, Response, 
         RequestHandler, RequestHandlerBuilder, 
         GenericRoutes,
         getUrlParam,
         FindManyOptions} from "@TenshiJS/modules/index";
import { UdcDTO, UdcController } from '@TenshiJS/builtin/udc';

/**
 * The simple lists of the application (module udc, role module UNIT_DYNAMIC_CENTRAL).
 * The type of a row must be one of GET /udc/types (the types of the modules that are on and
 * UDC.TYPES of the configuration); metadata is an optional JSON object.
 */
class UdcRoutes extends GenericRoutes{
    constructor() {
        super(new UdcController(), "/udc");
    }

    protected initializeRoutes() {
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

            const requiredBodyList: Array<string> = [
                req.body.code, 
                req.body.name, 
                req.body.value1
            ];

            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new UdcDTO(req))
                                    .setMethod("insertUdc")
                                    .setRequiredFiles(requiredBodyList, ["code", "name", "value1"])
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
