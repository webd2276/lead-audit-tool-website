// Netlify Functions v2 entry point. All logic lives in netlify/lib; this file only wires the route.
import { websiteAudit } from '../lib/api/handlers';

export default websiteAudit;
