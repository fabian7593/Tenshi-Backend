/*
    The routes of the role module: list the roles.
*/
import { Request, Response, 
         RequestHandler, RequestHandlerBuilder, 
          GenericRoutes } from "@TenshiJS/modules/index";
import { RoleController } from "@TenshiJS/builtin/user/index";
import { ROLE_LIST } from "@TenshiJS/generics/CoreListSpecs";

class RoleRoutes extends GenericRoutes {

    /**
     * Constructor for the UserRoutes class.
     * This class is responsible for initializing the routes for the User module.
     * It creates a new instance of the UserController class, passing in the User entity and
     * UserRepository as parameters.
     */
    constructor() {
        // Call the parent class constructor and pass in a new instance of the UserController
        // class, along with the User entity and UserRepository as parameters.
        super(new RoleController(), "/role");
    }


    protected initializeRoutes() {
        // Get all the roles of the users
        this.router.get(`${this.getRouterName()}/get_all`, async (req: Request, res: Response) => {
        
            const requestHandler: RequestHandler = 
            new RequestHandlerBuilder(res, req)
                .setMethod("GetAllRoles")
                .setListQuery(ROLE_LIST)
                .isValidateRole("ROLE")
                .build();

            this.getController().getAll(requestHandler);
        });
        this.describe("get", `${this.getRouterName()}/get_all`, { summary: "List the roles below yours (their id, name and code; GET /roles says more)" });
    }
}

export default RoleRoutes;
