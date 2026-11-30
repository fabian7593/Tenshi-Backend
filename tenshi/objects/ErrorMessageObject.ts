/*
    The shape of a database error as the adapters report it.
*/
interface ErrorMessage {
    errno: string;
    code: string;
    message: string;
}

export default ErrorMessage;