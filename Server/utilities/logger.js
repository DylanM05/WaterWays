const winston = require('winston');
const path = require('path');
const fs = require('fs');
const { reportError } = require('./monitoring');

const logsDir = path.join(__dirname, '../logs');
fs.mkdirSync(logsDir, { recursive: true });

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.printf(({ level, message, timestamp }) => `${timestamp} ${level}: ${message}`)
);

class ErrorReportingTransport extends winston.Transport {
  log(info, callback) { reportError(info.message); callback(); }
}

const fileOpts = { maxsize: 10 * 1024 * 1024, maxFiles: 5, tailable: true };
module.exports = winston.createLogger({
  level: 'info',
  format: logFormat,
  transports: [
    new winston.transports.File({ filename: path.join(logsDir, 'error.log'), level: 'error', ...fileOpts }),
    new winston.transports.File({ filename: path.join(logsDir, 'combined.log'), ...fileOpts }),
    new winston.transports.Console({ format: winston.format.combine(winston.format.colorize(), logFormat) }),
    new ErrorReportingTransport({ level: 'error' })
  ]
});
