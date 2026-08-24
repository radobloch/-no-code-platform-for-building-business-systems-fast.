/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { DataSource } from '@nocobase/data-source-manager';
import type { Collection, Database } from '@nocobase/database';
import type { PluginFileManagerServer } from './server';
import { resolveFileAccessFilter } from './resolve-file-access-filter';
import {
  getFilePlainObject,
  getFileRecordValue,
  hasStandardFileId,
  normalizeFileAccessExtname,
  trimPublicPath,
} from './utils';
import type { AttachmentModel } from './storages';

const DEFAULT_APP_NAME = 'main';
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const FILE_FIELDS = ['id', 'title', 'storageId', 'path', 'filename', 'extname', 'mimetype', 'size', 'url', 'meta'];

export type PermanentFileReference = {
  appName: string;
  dataSourceKey: string;
  collectionName: string;
  id: string;
  extname?: string;
};

export type ResolvedFileReference = {
  attachment: AttachmentModel;
  dataSourceKey: string;
  collectionName: string;
};

function fileReferenceError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

function stripPublicPath(pathname: string) {
  const publicPath = trimPublicPath(process.env.APP_PUBLIC_PATH);
  if (publicPath && (pathname === publicPath || pathname.startsWith(`${publicPath}/`))) {
    return pathname.slice(publicPath.length) || '/';
  }
  return pathname;
}

function getTrustedPublicOrigin() {
  const value = process.env.APP_PUBLIC_ORIGIN;
  if (!value) {
    return null;
  }
  try {
    return new URL(value).origin;
  } catch (error) {
    return null;
  }
}

export function parsePermanentFileReference(
  value: unknown,
  options: { allowTemporaryAccessToken?: boolean } = {},
): PermanentFileReference | null {
  if (typeof value !== 'string' || !value || value.startsWith('//')) {
    return null;
  }

  let url: URL;
  if (value.startsWith('/')) {
    url = new URL(value, 'http://localhost');
  } else {
    try {
      url = new URL(value);
    } catch (error) {
      return null;
    }
    const trustedOrigin = getTrustedPublicOrigin();
    if (!trustedOrigin || url.origin !== trustedOrigin) {
      return null;
    }
  }

  if (!options.allowTemporaryAccessToken && url.searchParams.has('temporaryAccessToken')) {
    return null;
  }

  const segments = stripPublicPath(url.pathname).split('/').filter(Boolean);
  if (segments[0] !== 'files') {
    return null;
  }
  if (segments.length !== 5) {
    throw fileReferenceError(404, 'Invalid file URL');
  }

  try {
    const appName = decodeURIComponent(segments[1]);
    const dataSourceKey = decodeURIComponent(segments[2]);
    const collectionName = decodeURIComponent(segments[3]);
    const fileIdSegment = decodeURIComponent(segments[4]);
    const extnameIndex = fileIdSegment.lastIndexOf('.');
    const extname = extnameIndex > 0 ? normalizeFileAccessExtname(fileIdSegment.slice(extnameIndex)) : '';
    const id = extname ? fileIdSegment.slice(0, extnameIndex) : fileIdSegment;

    if (
      !IDENTIFIER_PATTERN.test(appName) ||
      !IDENTIFIER_PATTERN.test(dataSourceKey) ||
      !IDENTIFIER_PATTERN.test(collectionName) ||
      !id ||
      id.includes('/') ||
      id.includes('\\') ||
      id.includes('\0')
    ) {
      throw fileReferenceError(404, 'Invalid file URL');
    }

    return {
      appName,
      dataSourceKey,
      collectionName,
      id,
      extname: extname || undefined,
    };
  } catch (error) {
    throw fileReferenceError(404, 'Invalid file URL');
  }
}

function isFileCollection(collection: Collection | undefined): collection is Collection {
  return Boolean(collection && (collection.name === 'attachments' || collection.options?.template === 'file'));
}

function createFileContext(ctx: Context, dataSource: DataSource, db: Database, collectionName: string) {
  const fileContext = Object.create(ctx) as Context;
  fileContext.app = ctx.app;
  fileContext.db = db;
  fileContext.database = db;
  fileContext.dataSource = dataSource;
  fileContext.state = {
    ...ctx.state,
    currentUser: ctx.state?.currentUser ?? ctx.auth?.user,
  };
  fileContext.action = {
    resourceName: collectionName,
    actionName: 'view',
    params: {},
  } as Context['action'];
  fileContext.getCurrentRepository = () => dataSource.collectionManager.getRepository(collectionName);
  if (typeof fileContext.throw !== 'function') {
    fileContext.throw = ((status: number, message?: string) => {
      throw fileReferenceError(status, message || `Request failed with status ${status}`);
    }) as Context['throw'];
  }
  return fileContext;
}

export async function resolvePermanentFileReference(
  plugin: PluginFileManagerServer,
  ctx: Context,
  value: unknown,
): Promise<ResolvedFileReference | null> {
  const reference = parsePermanentFileReference(value);
  if (!reference) {
    return null;
  }
  if (reference.appName !== (plugin.app.name || DEFAULT_APP_NAME)) {
    throw fileReferenceError(404, 'File not found');
  }

  const dataSource = plugin.app.dataSourceManager.get(reference.dataSourceKey);
  const collection = dataSource?.collectionManager.getCollection(reference.collectionName) as Collection | undefined;
  if (!dataSource || !isFileCollection(collection)) {
    throw fileReferenceError(404, 'File not found');
  }
  if (!hasStandardFileId(collection)) {
    throw fileReferenceError(500, 'File collection is missing standard id field');
  }

  const db = dataSource.collectionManager.db as Database | undefined;
  if (!db) {
    throw fileReferenceError(400, 'File data source does not support record lookup');
  }
  const fileContext = createFileContext(ctx, dataSource, db, collection.name);
  const repository = dataSource.collectionManager.getRepository(collection.name);
  let file = await repository.findOne({
    filter: { id: reference.id },
    fields: FILE_FIELDS,
    context: fileContext,
  });
  const storageId = getFileRecordValue(file, 'storageId');
  if (!file || (typeof storageId !== 'string' && typeof storageId !== 'number')) {
    throw fileReferenceError(404, 'File not found');
  }
  if (reference.extname && reference.extname !== getFileRecordValue(file, 'extname')) {
    throw fileReferenceError(404, 'File not found');
  }

  const authorizedByExtension = await plugin.authorizeFileAccess(fileContext, {
    appName: reference.appName,
    dataSourceKey: reference.dataSourceKey,
    collectionName: collection.name,
    id: reference.id,
    preview: false,
  });
  const publicAccess = Boolean(plugin.storagesCache.get(storageId)?.options?.public);
  const loggedInAttachmentAccess = collection.name === 'attachments' && Boolean(fileContext.state.currentUser);
  if (
    !publicAccess &&
    !loggedInAttachmentAccess &&
    !authorizedByExtension &&
    plugin.app.options.acl !== false &&
    dataSource.options?.useACL !== false &&
    dataSource.options?.acl !== false
  ) {
    const filter = await resolveFileAccessFilter(fileContext, collection, { id: reference.id });
    file = await repository.findOne({
      filter,
      fields: FILE_FIELDS,
      context: fileContext,
    });
    if (!file) {
      throw fileReferenceError(404, 'File not found');
    }
  }

  return {
    attachment: {
      ...(getFilePlainObject(file) as AttachmentModel),
      source: {
        dataSourceKey: reference.dataSourceKey,
        collectionName: collection.name,
        trustworthy: true,
      },
    },
    dataSourceKey: reference.dataSourceKey,
    collectionName: collection.name,
  };
}
