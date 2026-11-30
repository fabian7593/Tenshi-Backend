import * as fs from 'fs';
import * as path from 'path';
import ConfigManager  from "tenshi/config/ConfigManager";
import { maskSecretsForLog } from 'tenshi/utils/httpUtils';

/**
 * Function to get the current date and return it as a string in the format "app_DDMMYYYY.log".
 * It is computed on every write, so the file rotates every day.
 * @returns {string} The current date in the format "app_DDMMYYYY.log".
 */
export const getLogFileName = (today: Date = new Date()) => {
  // Get the day, month and year from the current date and pad them with leading zeros if necessary
  const dd = String(today.getDate()).padStart(2, '0');
  const mm = String(today.getMonth() + 1).padStart(2, '0'); // January is 0
  const yyyy = today.getFullYear();

  // Return the current date in the format "app_DDMMYYYY.log"
  return `app_${dd}${mm}${yyyy}.log`;
};

let logDir: string | null = null;

/** The log folder (URL_FILES.SAVE_LOGS, relative to this file), created on the first write. */
function getLogDir(): string {
  if (logDir === null) {
    const config = ConfigManager.getInstance().getConfig();
    logDir = path.join(__dirname, config.URL_FILES.SAVE_LOGS);
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
  }
  return logDir;
}

/** The configuration changed while the server runs: the next write reads URL_FILES.SAVE_LOGS again. */
export function refreshLogDirFromConfig(): void {
  logDir = null;
}

/**
 * Function to log a message with its type and timestamp.
 * Secrets (tokens, password hashes, "password=..." values) are masked before writing.
 *
 * @param {string} type - The type of the log message.
 * @param {string} message - The content of the log message.
 */
const logger = (type: string, message: string) => {
  try {
    // Create the log message with the current timestamp, type and message.
    const logMessage = `${new Date().toISOString()} - ${type} - ${maskSecretsForLog(String(message))}\n`;
    const logFilePath = path.join(getLogDir(), getLogFileName());

    // Append the log message to the log file.
    fs.appendFile(logFilePath, logMessage, (err) => {
      if (err) {
        console.error('Error writing to log file: ' + err.message);
      }
    });
  } catch (err: any) {
    console.error('Error writing to log file: ' + (err?.message ?? err));
  }
};

export default logger;
