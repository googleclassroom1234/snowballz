// supabase.js
const SUPABASE_URL = "https://halogmdtgbepodjnsncr.supabase.co/rest/v1/";
const SUPABASE_KEY = "sb_publishable_KvMukwUQ9yXm423hBnPP2A_W3ILJ8aG";

const sb = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_KEY
);

window.spatiumSupabase = sb;
