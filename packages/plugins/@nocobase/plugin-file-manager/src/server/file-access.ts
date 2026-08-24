/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type { DataSource } from '@nocobase/data-source-manager';
import type { PluginFileManagerServer } from './server';
import { parsePermanentFileReference } from './file-reference';
import { trimPublicPath } from './utils';

const DEFAULT_APP_NAME = 'main';

function getApiBasePath(dataSource: DataSource) {
  return trimPublicPath(dataSource.resourceManager?.options?.prefix);
}

export function createFileAccessMiddleware(plugin: PluginFileManagerServer) {
  return async function handleFileAccess(ctx: Context, next: Next) {
    const pathParams = parsePermanentFileReference(ctx.path, { allowTemporaryAccessToken: true });
    if (!pathParams) {
      return next();
    }
    if (!['GET', 'HEAD'].includes(ctx.method)) {
      return ctx.throw(405);
    }

    const temporaryAccessToken = ctx.query['temporaryAccessToken'];
    const params = {
      ...pathParams,
      preview: ctx.query.preview === '1',
      temporaryAccess: typeof temporaryAccessToken === 'string',
      temporaryAccessToken: typeof temporaryAccessToken === 'string' ? temporaryAccessToken : undefined,
    };
    if (params.preview && params.temporaryAccess) {
      return ctx.throw(404);
    }

    if (params.appName !== (plugin.app.name || DEFAULT_APP_NAME)) {
      return ctx.throw(404);
    }

    const dataSource = plugin.app.dataSourceManager.get(params.dataSourceKey);
    if (!dataSource) {
      return ctx.throw(404);
    }

    const originalPath = ctx.path;
    const originalDataSourceHeader = ctx.req.headers['x-data-source'];
    const originalDb = ctx.db;
    const originalOptionalAuth = ctx.state.optionalAuth;
    const originalFileAccess = ctx.state.fileAccess;
    const originalSkipAuthCheck = ctx.skipAuthCheck;

    try {
      ctx.path = `${getApiBasePath(dataSource)}/${encodeURIComponent(
        params.collectionName,
      )}:getFile/${encodeURIComponent(params.id)}`;
      ctx.req.headers['x-data-source'] = params.dataSourceKey;
      ctx.db = plugin.app.db;
      ctx.state.optionalAuth = !params.temporaryAccess;
      ctx.skipAuthCheck = params.temporaryAccess ? true : originalSkipAuthCheck;
      ctx.state.fileAccess = params;
      await plugin.app.dataSourceManager.middleware()(ctx, async () => {});
    } finally {
      ctx.path = originalPath;
      if (originalDataSourceHeader === undefined) {
        delete ctx.req.headers['x-data-source'];
      } else {
        ctx.req.headers['x-data-source'] = originalDataSourceHeader;
      }
      ctx.db = originalDb;
      ctx.state.optionalAuth = originalOptionalAuth;
      ctx.state.fileAccess = originalFileAccess;
      ctx.skipAuthCheck = originalSkipAuthCheck;
    }
  };
}
