import type { NextFunction, Request, Response } from 'express';
import type { ReadStream } from 'node:fs';
import { getAuth } from '../../middlewares/auth.middleware.js';
import { ApiResponse } from '../../utils/ApiResponse.js';
import { createLogger, serializeError } from '../../utils/logger.js';
import { contentDisposition, sanitizeFileName } from './document-storage.js';
import * as documents from './documents.service.js';
import type { DocumentFileQuery, ListDocumentsQuery, UpdateDocumentInput, UploadDocumentFields } from './documents.validation.js';

const log = createLogger('documents');

const idParam = (res: Response) => (res.locals.params as { id: string }).id;
const userId = (res: Response) => getAuth(res).userId;

/** A private file ready to stream (customer document or DQA request file). */
export interface SendableFile {
  document: { id: string; name: string; extension: string; mimeType: string };
  stream: ReadStream;
  size: number;
}

/** Streams an opened document. Private, never cached, never sniffed or executed by the browser. */
export async function sendDocument(res: Response, opened: SendableFile, disposition: 'inline' | 'attachment'): Promise<void> {
  const { document, stream, size } = opened;
  const fileName = `${sanitizeFileName(document.name, 'document').replace(/\.(pdf|jpe?g|png)$/i, '')}.${document.extension}`;
  res.status(200);
  res.setHeader('Content-Type', document.mimeType);
  res.setHeader('Content-Length', String(size));
  res.setHeader('Content-Disposition', contentDisposition(disposition, fileName));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  await new Promise<void>((resolve) => {
    stream.once('error', (error) => {
      log.error('Document stream failed', { documentId: document.id, error: serializeError(error) });
      res.destroy(error);
      resolve();
    });
    res.once('close', () => {
      stream.destroy();
      resolve();
    });
    stream.pipe(res);
  });
}

/** Before the multipart body is read: signed-in account still exists and is under its document cap. */
export async function checkUploadAllowed(_req: Request, res: Response, next: NextFunction) {
  await documents.assertCanUpload(userId(res));
  next();
}

export async function upload(req: Request, res: Response) {
  const platform = req.get('x-dqa-client') === 'web' ? 'web' : 'mobile';
  const document = await documents.createDocument(userId(res), platform, req.body as UploadDocumentFields, req.file);
  ApiResponse.created(res, { document }, 'تم حفظ المستند');
}

export async function list(_req: Request, res: Response) {
  ApiResponse.success(res, await documents.listDocuments(userId(res), res.locals.query as ListDocumentsQuery));
}

export async function summary(_req: Request, res: Response) {
  ApiResponse.success(res, await documents.getDocumentSummary(userId(res)));
}

export async function getOne(_req: Request, res: Response) {
  ApiResponse.success(res, { document: await documents.getDocument(userId(res), idParam(res)) });
}

export async function file(_req: Request, res: Response) {
  const { disposition } = res.locals.query as DocumentFileQuery;
  await sendDocument(res, await documents.openOwnDocument(userId(res), idParam(res)), disposition);
}

export async function update(req: Request, res: Response) {
  const document = await documents.updateDocument(userId(res), idParam(res), req.body as UpdateDocumentInput);
  ApiResponse.success(res, { document }, 'تم حفظ التعديلات');
}

export async function remove(_req: Request, res: Response) {
  ApiResponse.success(res, await documents.deleteDocument(userId(res), idParam(res)), 'تم حذف المستند');
}
