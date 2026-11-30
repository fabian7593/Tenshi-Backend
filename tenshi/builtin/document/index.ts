/*
    Public barrel of the document module: entity, controller and DTO.
*/
export { Document } from "@TenshiJS/entity/Document";
export { default as DocumentController } from "@TenshiJS/builtin/document/controllers/DocumentController";
export { default as DocumentDTO } from "@TenshiJS/builtin/document/dtos/DocumentDTO";
export { default as multer } from "multer";
export { setNameDocument } from '@TenshiJS/utils/FileUtils';