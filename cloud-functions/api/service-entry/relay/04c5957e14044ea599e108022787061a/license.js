import { getStore } from '@edgeone/pages-blob';
import { createLicenseApi } from '../../../../../lib/license-api.mjs';

export function onRequest(context) {
  return createLicenseApi({ getStore, env: context.env || {} })(context);
}
