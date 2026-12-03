import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

// Turn a Dropbox/Drive share link into a direct download URL.
function toDirectUrl(raw) {
  let url = String(raw || '').trim();
  if (!url) return '';
  try {
    const u = new URL(url);
    if (/(^|\.)dropbox\.com$/i.test(u.hostname) || /(^|\.)dropboxusercontent\.com$/i.test(u.hostname)) {
      u.searchParams.set('dl', '1');
      return u.toString();
    }
    if (/docs\.google\.com$/i.test(u.hostname)) {
      const m = u.pathname.match(/\/d\/([^/]+)/);
      if (m) return `https://drive.google.com/uc?export=download&id=${m[1]}`;
    }
    return u.toString();
  } catch {
    return '';
  }
}

function fileNameFrom(url, contentType) {
  let name = 'budget';
  try {
    const path = new URL(url).pathname;
    const last = decodeURIComponent(path.split('/').pop() || '');
    if (last) name = last;
  } catch {
    /* keep default */
  }
  if (!/\.[a-z0-9]{2,5}$/i.test(name)) {
    const ext = /pdf/i.test(contentType || '') ? '.pdf' : /sheet|excel/i.test(contentType || '') ? '.xlsx' : '';
    name = `budget${ext}`;
  }
  return name.replace(/[^A-Za-z0-9._-]+/g, '_');
}

const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    categories: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Budget line item / trade name exactly as written' },
          original_budget: { type: 'number', description: 'Original budgeted amount for this line' },
          revised_budget: { type: 'number', description: 'Revised or current budgeted amount for this line' },
        },
        required: ['name'],
      },
    },
    total_budget: { type: 'number', description: 'Grand total of the budget, if shown' },
  },
  required: ['categories'],
};

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const directUrl = toDirectUrl(body.url);
    if (!directUrl) return Response.json({ error: 'A valid https link to the budget file is required' }, { status: 400 });

    const fileRes = await fetch(directUrl, { signal: AbortSignal.timeout(60000) });
    if (!fileRes.ok) {
      return Response.json(
        { error: `Could not download the budget file (${fileRes.status}). Check that the share link is public.` },
        { status: 400 },
      );
    }
    const contentType = fileRes.headers.get('content-type') || '';
    if (/text\/html/i.test(contentType)) {
      return Response.json(
        { error: 'That link opens a web page, not the file. Use the direct file share link from Dropbox.' },
        { status: 400 },
      );
    }

    const bytes = new Uint8Array(await fileRes.arrayBuffer());
    if (bytes.length === 0) return Response.json({ error: 'The file is empty' }, { status: 400 });

    const name = fileNameFrom(directUrl, contentType);
    const file = new File([bytes], name, { type: contentType || 'application/octet-stream' });
    const uploaded = await base44.asServiceRole.integrations.Core.UploadPrivateFile({ file });
    const fileUri = uploaded?.file_uri || uploaded?.file_url;
    if (!fileUri) return Response.json({ error: 'Could not store the budget file' }, { status: 500 });

    const result = await base44.asServiceRole.integrations.Core.ExtractDataFromUploadedFile({
      file_url: fileUri,
      json_schema: EXTRACTION_SCHEMA,
    });

    if (result?.status !== 'success' || !result?.output) {
      return Response.json(
        { error: result?.details || 'Could not read the budget amounts from that file' },
        { status: 422 },
      );
    }

    const rows = Array.isArray(result.output.categories) ? result.output.categories : [];
    const categories = rows
      .map((r) => ({
        name: String(r.name || '').trim(),
        original_budget: r.original_budget != null && r.original_budget !== '' ? Number(r.original_budget) : null,
        revised_budget: r.revised_budget != null && r.revised_budget !== '' ? Number(r.revised_budget) : null,
      }))
      .filter((r) => r.name && (r.original_budget != null || r.revised_budget != null));

    return Response.json({
      file_name: name,
      total_budget: result.output.total_budget != null ? Number(result.output.total_budget) : null,
      categories,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}