/*
    The shape of an entry of statusResponse.json: name, id, HTTP status and text.
*/
//Status response object
interface StatusResponseObject {
    name: string;
    id: number;
    httpStatus: number;
}

export default StatusResponseObject;