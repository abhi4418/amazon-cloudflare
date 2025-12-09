import { HTTPException } from "hono/http-exception";

export interface AmazonApiProps {
  amazonBase: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: any;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}

export const amazonApi = async <T>(props: AmazonApiProps) => {
  const { amazonBase, method, path, body, headers = {}, query } = props;

  const url = new URL(path, amazonBase);

  if (query) {
    Object.keys(query).forEach((key) =>
      url.searchParams.append(key, query[key])
    );
  }

  const response = await fetch(url.toString(), {
    method,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const { status, ok } = response;
  const responseText = await response.text();
  const result = tryParseJson(responseText);

  if (!ok) {
    console.error(`API Error: ${status}`, {
      url: url.toString(),
      method,
      status,
      responsePreview: responseText.substring(0, 500),
    });
    throw new HTTPException(status as any, {
      message: `API Error Occured with status code ${status}`,
    });
  }

  return result as T;
};

const tryParseJson = (text: string) => {
  try {
    return JSON.parse(text) as any;
  } catch {
    try {
      const splitted = text.split("\n&&&\n");
      if (splitted.length < 3) throw new Error();

      return splitted
        .map((s) => {
          try {
            return JSON.parse(s);
          } catch {
            return null;
          }
        })
        .filter((s) => s) as any[];
    } catch {
      return text as string;
    }
  }
};
