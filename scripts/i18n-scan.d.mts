export interface FoundText {
  file: string;
  text: string;
  line: number;
}
export const ROOT: string;
export function isInterface(file: string): boolean;
export function textsOf(path: string, source?: string): { text: string; line: number }[];
export function scan(filter?: (file: string) => boolean): FoundText[];
export function missing(dictionaries: Record<string, string>[], filter?: (file: string) => boolean): FoundText[];
