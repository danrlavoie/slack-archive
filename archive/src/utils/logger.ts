import winston from 'winston';
import path from 'path';

const logDir = path.join(process.cwd(), 'logs');

// Bounded rotation: in the container this writes to /app/logs, which
// grows forever without maxsize/maxFiles — winston's built-in rotation
// caps each file at maxsize and keeps at most maxFiles archived copies.
const MAX_SIZE = 5 * 1024 * 1024;
const MAX_FILES = 3;

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    // Write to console
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      )
    }),
    // Write to log files (rotated, bounded)
    new winston.transports.File({
      filename: path.join(logDir, 'error.log'),
      level: 'error',
      maxsize: MAX_SIZE,
      maxFiles: MAX_FILES,
    }),
    new winston.transports.File({
      filename: path.join(logDir, 'archive.log'),
      maxsize: MAX_SIZE,
      maxFiles: MAX_FILES,
    })
  ]
});
