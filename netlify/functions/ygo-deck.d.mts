export interface ParsedPublicDeck {
  title: string;
  main: Array<{ code: string; count: number; name: string }>;
  extra: Array<{ code: string; count: number; name: string }>;
  side: Array<{ code: string; count: number; name: string }>;
}
export function parseDeckHtml(html: string): ParsedPublicDeck;
declare function handler(request: Request): Promise<Response>;
export default handler;
