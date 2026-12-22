import { defineConfig } from "vite";

const backend = process.env.ROOFLINE_URL || "http://127.0.0.1:8008";
const proxy = { "/api/roofline": backend, "/api/planning": backend };
export default defineConfig({ server: { proxy }, preview: { proxy } });
