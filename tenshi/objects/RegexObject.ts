/*
    The shape of an entry of regex.json: a pattern and its message.
*/
//Status response object
interface RegexObject {
    message: string;
    regex: string;
}

export default RegexObject;