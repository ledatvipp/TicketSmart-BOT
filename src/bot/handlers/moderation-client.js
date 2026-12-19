import axios from 'axios';
export const moderationApi = axios.create({ baseURL: `${process.env.API_URL || `http://localhost:${process.env.PORT || 3001}`}/api/moderation`, timeout: 30_000, headers: process.env.BOT_API_SECRET ? { 'X-Bot-Secret': process.env.BOT_API_SECRET } : {} });
export async function moderationRequest(method, path, body) { const response = await moderationApi.request({ method, url: path, data: body }); if (response.data?.success !== true) throw new Error('Moderation API từ chối yêu cầu'); return response.data.data; }
