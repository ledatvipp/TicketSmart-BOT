// Only resource names/IDs are exposed; no member list or message content.
export async function discordResources(_req, res) {
  const guildId = process.env.GUILD_ID;
  const token = process.env.BOT_TOKEN;
  if (!guildId || !token) return res.status(503).json({ success: false, message: 'Discord chưa được cấu hình' });
  try {
    const results = await Promise.all(['channels', 'roles'].map(async kind => {
      const response = await fetch(`https://discord.com/api/v10/guilds/${guildId}/${kind}`, {
        headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Không tải được danh sách Discord');
      return response.json();
    }));
    res.json({ success: true, data: {
      channels: results[0].filter(c => [0, 5, 10, 11, 12, 15].includes(c.type)).map(c => ({ id: c.id, name: c.name, type: c.type, parentId: c.parent_id || null })),
      roles: results[1].filter(r => r.id !== guildId && !r.managed).map(r => ({ id: r.id, name: r.name })),
    } });
  } catch {
    res.status(502).json({ success: false, message: 'Không tải được kênh/role Discord; có thể nhập ID thủ công' });
  }
}
