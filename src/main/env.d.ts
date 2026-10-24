// Vite `?raw` imports in the main process (SQL migrations, persona.default.md).
declare module '*?raw' {
  const content: string;
  export default content;
}
