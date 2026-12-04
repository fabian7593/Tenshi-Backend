/*
    Reads messages.json and statusResponse.json: the text of a message key and the status of a name.
*/
import ConfigManager, { resolveAppFile } from "tenshi/config/ConfigManager";
import { ConstGeneral } from "tenshi/consts/Const";
const config = ConfigManager.getInstance().getConfig();

// The json files: the messages of the framework, and the ones of the application (src/data/json/messages.json)
const messages = require(ConstGeneral.MESSAGES_JSON);
let dynamic_messages: any = {};
try{
   dynamic_messages = require(ConstGeneral.DYNAMIC_MESSAGES_JSON);
}catch(error){}


//Regexes import: absolute path, or relative to the working folder / application folder
let regexes : any;
try {
  regexes = require(resolveAppFile(config.URL_FILES.REGEX_JSON));
} catch (error) {
  regexes = require(`../..${config.URL_FILES.REGEX_JSON}`);
}

const statusResponseList = require('tenshi/data/json/statusResponse.json');
const errorDbList = require('tenshi/data/json/errorDBList.json');

//Class and Objects imported
import ErrorMessage from "tenshi/objects/ErrorMessageObject";
import StatusResponseObject from "tenshi/objects/StatusResponseObject";
import RegexObject from "tenshi/objects/RegexObject";

/*
  Json Utils class use all information of the files in the json folder
*/
// The messages in Spanish (messages.es.json): only the keys that have a translation; every other key answers in English
let spanish_messages: Record<string, string> = {};
try {
   spanish_messages = require(ConstGeneral.MESSAGES_ES_JSON);
} catch (error) {}

/** The language of an Accept-Language header that has messages ("es"), or "en". Only the first (preferred) language counts. */
export function messageLanguageOf(header: unknown): "en" | "es" {
  const first = String(Array.isArray(header) ? header[0] ?? "" : header ?? "").split(",")[0].trim().toLowerCase();
  return /^es(-|_|;|$)/.test(first) ? "es" : "en";
}

// Get the message of json file message. [language] "es" gives the Spanish text when the key has one (the
// application may still rewrite a key in its own messages.json: that text wins).
export function getMessage(key : string, language: "en" | "es" = "en"): string {

  if(key === "") {
    return key;
  }

  // The application adds its own messages and may rewrite (or translate) the ones of the framework
  const message = dynamic_messages[key] || (language === "es" ? spanish_messages[key] : undefined) || messages[key];
  return message ? message : `Message Missed : ${key}`;
}

//Get Regex Object
export function getRegex(title : string): RegexObject {
  const regex = regexes[title];
  return regex as RegexObject;
}

//Get Status Response Object
export function getStatus(title: string): StatusResponseObject {
  const status  = statusResponseList[title];
  return status as StatusResponseObject;
}


function getErrorCode(error: string): string | null {
  // Divide el mensaje por los dos puntos para obtener el código de error
  const parts = error.split(':');
  return parts.length > 0 ? parts[0].trim() : null;
}

//Get error of the DB with the SQL State
export function getErrorDBbySqlState(errorMessage: string): ErrorMessage | null {
   
    const errors: ErrorMessage[] = errorDbList;
    const errorCode = getErrorCode(errorMessage);

    if (!errorCode) {
        const erroNoMatch = errorMessage.match(/no: (\w+)/);
        let errno = "";
        
        if (erroNoMatch) {
            errno = erroNoMatch[1];
        } else {
            return null;
        }

        const error = errors.find(error => error.errno === errno);
        if (error) {
            return error;
        } else {
            return null;
        }
    }else{
        const error = errors.find(error => error.code === errorCode);
        if (error) {
            return error;
        } else {
            return null;
        }
    }
}


//Get Error DB by driver code (ER_DUP_ENTRY...)
export function getErrorDBbyCode(code: string): ErrorMessage | null {
  const errors: ErrorMessage[] = errorDbList;
  return errors.find(error => error.code === code) ?? null;
}

//Get Error DB by No
export function getErrorDBbyNo(errorNo: string): ErrorMessage | null {
  const errors: ErrorMessage[] = errorDbList;
  const error = errors.find(error => error.errno === errorNo);
  
  if (error) {
      return error;
  } else {
      return null;
  }
}
