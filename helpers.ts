import type { VercelRequest, VercelResponse } from "@vercel/node";

export type Captured = { status: number; body: any; headers: Record<string, string> };

export function mockReq(init: {
  method?: string;
  body?: any;
  query?: Record<string, any>;
  headers?: Record<string, string>;
}): VercelRequest {
  return {
    method: init.method ?? "POST",
    body: init.body ?? {},
    query: init.query ?? {},
    headers: { "x-forwarded-for": "203.0.113.9", ...(init.headers ?? {}) },
    socket: { remoteAddress: "203.0.113.9" },
  } as unknown as VercelRequest;
}

export function mockRes(): { res: VercelResponse; out: Captured } {
  const out: Captured = { status: 0, body: null, headers: {} };
  const res: any = {
    setHeader(k: string, v: string) {
      out.headers[k.toLowerCase()] = String(v);
      return res;
    },
    status(code: number) {
      out.status = code;
      return res;
    },
    send(payload: string) {
      try {
        out.body = JSON.parse(payload);
      } catch {
        out.body = payload;
      }
      return res;
    },
    json(payload: any) {
      out.body = payload;
      return res;
    },
    end() {
      return res;
    },
  };
  return { res: res as VercelResponse, out };
}

export async function call(
  handler: (req: VercelRequest, res: VercelResponse) => any,
  init: Parameters<typeof mockReq>[0],
): Promise<Captured> {
  const req = mockReq(init);
  const { res, out } = mockRes();
  await handler(req, res);
  return out;
}
