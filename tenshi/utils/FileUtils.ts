import { randomBytes } from 'crypto';
import { Document } from '@TenshiJS/entity/Document';
import ConfigManager  from "@TenshiJS/config/ConfigManager";
import { safeFileName } from "@TenshiJS/services/FileStorage/IFileStorage";

/**
 * The extension of an uploaded file name, made safe for a storage key: letters and digits only,
 * at most 10, lower case; "bin" when it has none. (A name like "x.p/../h" must never reach the disk.)
 */
export function safeExtension(fileName: string): string {
    if (!fileName.includes('.')) {
        return 'bin';
    }
    const lastPart = fileName.split('.').pop() ?? '';
    const cleaned = lastPart.replace(/[^A-Za-z0-9]+/g, '').slice(0, 10).toLowerCase();
    return cleaned === '' ? 'bin' : cleaned;
}

/**
 * Sets the name of a document and updates the document object with the new name and other properties.
 *
 * @param {Express.Multer.File} file - The file object containing information about the uploaded file.
 * @param {Document} documentBody - The document object to update.
 * @return {Document} - The updated document object.
 */
export function setNameDocument (file : Express.Multer.File,  documentBody : Document ): Document{
    // Extract the original file name from the file object.
    let fileName : string = file.originalname; 

    // Extract the file extension from the file name (it becomes part of a storage key)
    const extension = safeExtension(fileName);

    // Update the extension property of the document object.
    documentBody.extension = extension;

    // Get the current date and time in a formatted string.
    const formatDate = formatDateFunction();

    // Construct the name of the document using various properties of the document object.
    const name = (!documentBody.title ? (documentBody.action_type + "__" + documentBody.table +  "__" + documentBody.id_for_table) : documentBody.title);

    // Construct the file name using the name and other properties of the document object.
    // Only letters, digits, ".", "_" and "-" (it is the key of the storage: never a path), plus a
    // random part so two uploads of the same title in the same second never collide.
    fileName = safeFileName(name + "__" + documentBody.type + "__" + formatDate + "__" + randomBytes(4).toString('hex')).slice(0, 180);

    // Update the file name and title properties of the document object.
    documentBody.file_name = fileName + "." + extension;
    documentBody.title = (!documentBody.title ? file.originalname : documentBody.title);
    documentBody.description = (!documentBody.description ? "" : documentBody.description);
    documentBody.is_public = (!documentBody.is_public ? false : documentBody.is_public);

    // Update the code property of the document object.
    documentBody.code = fileName.toUpperCase();

    // Return the updated document object.
    return documentBody;
} 

/**
 * This function returns the current date and time in a formatted string.
 * 
 * @return {string} The formatted date and time string.
 */
const formatDateFunction = () => {
    // Get the configuration object
    const config = ConfigManager.getInstance().getConfig();

    try {
        // Create a new Date object
        const date = new Date();

        // Format the date part of the date-time string
        const formattedDate = date.toLocaleDateString(config.SERVER.FORMAT_DATE)
            .replace(/\//g, ''); // Remove slashes from the formatted date string

        // Format the time part of the date-time string
        const formattedTime = date.toLocaleTimeString(config.SERVER.FORMAT_DATE)
            .replace(/:/g, ''); // Remove colons from the formatted time string

        // Concatenate the formatted date and time strings
        const formattedDateTime = formattedDate + formattedTime;

        return formattedDateTime;
    } catch (error) {
        // Return an empty string if an error occurs
        return "";
    }
}

