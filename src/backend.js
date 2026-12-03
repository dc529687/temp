/* src/backend.js — lazy-loaded only when signing in, signing up, or restoring a session */
import { createClient } from "@aws-amplifygen3/backend-client-js";

const BACKEND_URL = typeof __BACKEND_URL__ === "string" ? __BACKEND_URL__ : "";
const BACKEND_KEY = typeof __BACKEND_KEY__ === "string" ? __BACKEND_KEY__ : "";

export const backend =
  BACKEND_URL && BACKEND_KEY ? createClient(BACKEND_URL, BACKEND_KEY) : null;
