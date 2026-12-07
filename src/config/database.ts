import mongoose from 'mongoose';
import { createLogger, serializeError } from '../utils/logger.js';
import { env } from './env.js';

const log = createLogger('db');

mongoose.set('strictQuery', true);

// Only host and database name are logged, never the connection string (it contains credentials).
mongoose.connection.on('connected', () => {
  log.info('Connected to MongoDB', { host: mongoose.connection.host, database: mongoose.connection.name });
});
mongoose.connection.on('disconnected', () => {
  log.warn('Disconnected from MongoDB');
});
mongoose.connection.on('reconnected', () => {
  log.info('Reconnected to MongoDB');
});
mongoose.connection.on('error', (error: Error) => {
  log.error('MongoDB connection error', { error: { name: error.name, message: error.message } });
});

/** Opens the shared Mongoose connection. Throws if the initial connection fails. */
export async function connectDatabase(): Promise<void> {
  await mongoose.connect(env.mongoUri, {
    serverSelectionTimeoutMS: 10_000,
    // Development builds indexes automatically; production uses ensureIndexes() once at startup.
    autoIndex: !env.isProduction,
  });
}

/**
 * Creates any index declared in the schemas that does not exist yet (unique email / phone, TTL
 * clean-up of expired OTPs and sessions, ...). Never drops or modifies existing indexes and never
 * touches documents, so it is safe on a database that already holds data. A failure (for example
 * existing duplicates blocking a unique index) is logged and does not stop the server.
 */
export async function ensureIndexes(): Promise<void> {
  for (const name of mongoose.modelNames()) {
    try {
      await mongoose.model(name).createIndexes();
    } catch (error) {
      log.error('Could not create indexes', { model: name, error: serializeError(error) });
    }
  }
  log.info('Indexes checked', { models: mongoose.modelNames().length });
}

/** Closes the shared Mongoose connection. Safe to call when already closed. */
export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.disconnected) {
    await mongoose.disconnect();
  }
}

/** Human-readable connection state, used by the health check. */
export function getDatabaseStatus(): string {
  return mongoose.ConnectionStates[mongoose.connection.readyState] ?? 'unknown';
}

export function isDatabaseConnected(): boolean {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}
