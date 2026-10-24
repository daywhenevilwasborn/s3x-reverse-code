/// <reference types="vite/client" />
import type { DeskApi } from '@shared/desk-api';

declare global {
  interface Window {
    desk: DeskApi;
  }
}
