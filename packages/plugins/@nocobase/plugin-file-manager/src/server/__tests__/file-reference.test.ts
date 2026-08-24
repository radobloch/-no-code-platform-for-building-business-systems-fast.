/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parsePermanentFileReference, resolvePermanentFileReference } from '../file-reference';

const originalPublicPath = process.env.APP_PUBLIC_PATH;
const originalPublicOrigin = process.env.APP_PUBLIC_ORIGIN;

afterEach(() => {
  if (originalPublicPath === undefined) {
    delete process.env.APP_PUBLIC_PATH;
  } else {
    process.env.APP_PUBLIC_PATH = originalPublicPath;
  }
  if (originalPublicOrigin === undefined) {
    delete process.env.APP_PUBLIC_ORIGIN;
  } else {
    process.env.APP_PUBLIC_ORIGIN = originalPublicOrigin;
  }
});

describe('permanent file references', () => {
  it('parses relative permanent file paths with APP_PUBLIC_PATH', () => {
    process.env.APP_PUBLIC_PATH = '/nocobase';

    expect(parsePermanentFileReference('/nocobase/files/main/another/reports/42.xlsx')).toEqual({
      appName: 'main',
      dataSourceKey: 'another',
      collectionName: 'reports',
      id: '42',
      extname: '.xlsx',
    });
  });

  it('parses absolute urls only for APP_PUBLIC_ORIGIN', () => {
    process.env.APP_PUBLIC_ORIGIN = 'https://nocobase.example.com';

    expect(parsePermanentFileReference('https://nocobase.example.com/files/main/main/attachments/24.pdf')).toEqual({
      appName: 'main',
      dataSourceKey: 'main',
      collectionName: 'attachments',
      id: '24',
      extname: '.pdf',
    });
    expect(parsePermanentFileReference('https://cdn.example.com/files/main/main/attachments/24.pdf')).toBeNull();
  });

  it('does not treat temporary access urls as permanent file references', () => {
    expect(
      parsePermanentFileReference('/files/main/main/attachments/24.pdf?temporaryAccessToken=temporary-token'),
    ).toBeNull();
  });

  it('rejects malformed permanent file paths', () => {
    expect(() => parsePermanentFileReference('/files/main/main/attachments')).toThrow('Invalid file URL');
    expect(() => parsePermanentFileReference('/files/main/main/attachments/%2Fetc%2Fpasswd')).toThrow(
      'Invalid file URL',
    );
  });

  it('resolves file records with the actor ACL filter and trustworthy source metadata', async () => {
    const file = {
      id: 42,
      title: 'Report',
      filename: 'report.xlsx',
      extname: '.xlsx',
      path: 'reports',
      storageId: 1,
    };
    const findOne = vi.fn().mockResolvedValueOnce(file).mockResolvedValueOnce(file);
    const resolveActionParams = vi.fn(async () => ({
      mergedParams: {
        filter: { $and: [{ id: '42' }, { ownerId: 7 }] },
      },
    }));
    const collection = {
      name: 'reports',
      options: { template: 'file' },
      getField: (name: string) => (name === 'id' ? { name: 'id' } : undefined),
    };
    const db = { getRepository: () => ({ findOne }) };
    const dataSource = {
      options: { useACL: true },
      acl: { resolveActionParams },
      collectionManager: {
        db,
        getCollection: () => collection,
        getRepository: () => ({ findOne }),
      },
    };
    const plugin = {
      app: {
        name: 'main',
        options: { acl: true },
        dataSourceManager: { get: () => dataSource },
      },
      storagesCache: new Map([[1, { options: { public: false } }]]),
      authorizeFileAccess: vi.fn(async () => false),
    };
    const context = {
      app: plugin.app,
      state: {
        currentRole: 'member',
        currentRoles: ['member'],
        currentUser: { id: 7 },
      },
      auth: { user: { id: 7 } },
    };

    const result = await resolvePermanentFileReference(
      plugin as never,
      context as never,
      '/files/main/main/reports/42.xlsx',
    );

    expect(resolveActionParams).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ currentUser: { id: 7 }, currentRoles: ['member'] }),
        dataSource,
        db,
      }),
      {
        resourceName: 'reports',
        actionName: 'view',
        params: { filter: { id: '42' } },
      },
    );
    expect(findOne).toHaveBeenNthCalledWith(2, {
      filter: { $and: [{ id: '42' }, { ownerId: 7 }] },
      fields: expect.arrayContaining(['id', 'storageId', 'filename', 'extname']),
      context: expect.any(Object),
    });
    expect(result).toEqual({
      attachment: {
        ...file,
        source: {
          dataSourceKey: 'main',
          collectionName: 'reports',
          trustworthy: true,
        },
      },
      dataSourceKey: 'main',
      collectionName: 'reports',
    });
  });
});
