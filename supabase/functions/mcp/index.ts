// monocore の MCP サーバー(Streamable HTTP、ステートレス)。claude.ai のカスタムコネクタ(Claude Duet など
// クラウド側のクライアント)から、ユーザー本人として呼ばれる。設計と理由は docs/mcp.md。
//
// 認証は Supabase Auth を OAuth 2.1 の認可サーバーにして行う。この関数は service_role のキーを持たない:
// 受け取ったユーザーのトークンで PostgREST を呼ぶので、RLS が通常のログインと同じように効く。
//   1. withOAuthProtectedResource: クライアントが認可サーバーを見つけるためのメタデータ(RFC 9728)を返し、
//      未認証の要求には WWW-Authenticate を付けて 401 を返す。
//   2. withSupabase({ auth: 'user' }): トークンを JWKS で検証し(HS256 は拒否。本番は ES256)、そのユーザーに
//      絞った Supabase クライアントを渡す。
// ゲートウェイの JWT 検証は supabase/config.toml の [functions.mcp] verify_jwt = false で切ってある(上の
// 2つが検証する。切らないと未認証の discovery がゲートウェイで落ちる)。
//
// 今は疎通確認のための最小版(ツールは ping と check_access だけ)。予定・日次メモ・inbox のツールは、この疎通を
// claude.ai のコネクタ経由で確かめてから足す。
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'

import { createMcpHandler, McpServer } from 'npm:@modelcontextprotocol/server@^2.0.0'
import { pipeline } from 'npm:@supabase/middleware@1'
import { withOAuthProtectedResource, withSupabase } from 'npm:@supabase/server@1'
import { z } from 'npm:zod@^4.3.6'

Deno.serve(
  pipeline(
    [withOAuthProtectedResource(), withSupabase({ auth: 'user' })],
    async (req, { supabase }) => {
      // Edge Functions はステートレスなので、要求ごとに新しいサーバーを作る。
      const handler = createMcpHandler(() => {
        const server = new McpServer({ name: 'monocore', version: '0.1.0' })

        server.registerTool(
          'ping',
          {
            title: 'Ping',
            description: '疎通確認。monocore の MCP サーバーに届いていれば pong を返す。DB には触れない。',
            inputSchema: z.object({}),
            annotations: { readOnlyHint: true },
          },
          () => ({ content: [{ type: 'text', text: 'pong' }] }),
        )

        server.registerTool(
          'check_access',
          {
            title: 'Check access',
            description:
              'ログイン中のユーザーとして DB を読めるかの確認。inboxes の行のうち、RLS を通って見える件数だけを返す(中身は返さない)。',
            inputSchema: z.object({}),
            annotations: { readOnlyHint: true },
          },
          async () => {
            const { count, error } = await supabase
              .from('inboxes')
              .select('user_id', { count: 'exact', head: true })
            if (error) throw new Error(error.message)
            return { content: [{ type: 'text', text: JSON.stringify({ inboxes_visible_under_rls: count }) }] }
          },
        )

        return server
      })

      return handler.fetch(req)
    },
  ),
)
