# MID-STORE NFC Manager — versão inicial (PWA + servidor)

PWA responsivo para **lojista apenas consultar e ativar** cartuchos NFC após a venda. Você, como administrador, gera RG e link, cadastra o jogo e grava a URL na tag. Nada é escrito nas tags pelo lojista.

## Recursos incluídos

- Login do lojista e administrador por usuário/senha; sessões de 7 dias em cookie HttpOnly + Secure + SameSite=Strict.
- Tela do lojista: leitura NFC pelo Chrome Android ou consulta manual por RG, confirmação de ativação, consulta e histórico.
- Tela administrativa: criar cartucho com RG aleatório criptográfico (128 bits / 32 caracteres hexadecimais), copiar URL para gravação, criar lojista e revogar ativação.
- Backend Cloudflare Worker com banco D1, registros de auditoria, hashing PBKDF2 de senhas, rate limit básico de login e validação de origem das operações.
- Endpoint público `/c/<RG>`: antes da ativação exibe bloqueio; depois da ativação pode direcionar ao Servidor-GBA caso `GAME_BASE_URL` esteja configurada.

## Importante: limites desta versão

**Esta é uma primeira versão funcional do gerenciamento de ativações; não foi integrada ao repositório Servidor-GBA.** O programa de jogo atual ainda carrega ROMs públicas de `jogos/`, então alguém pode acessá-las sem passar pela ativação. Também é possível copiar o endereço gravado em uma NTAG213/215/216 ativada e abri-lo sem o cartucho, porque é um URL estático.

`GAME_BASE_URL` faz um redirecionamento para o parâmetro `?jogo=...` do Servidor-GBA, **não protege ROMs**. Para obrigar efetivamente a passagem pelo servidor de autorização no fluxo do jogo, é necessário migrar ROMs para armazenamento privado e implementar entrega autorizada. Para exigir prova de leitura física a cada sessão, usar NFC criptográfico como NTAG 424 DNA. Nenhuma mudança no código atual simula essas proteções.

**Antes de uso comercial**, revise autenticação, controle de tentativas distribuído, backup, política de contas, monitoração e auditoria; valide no celular real e teste concorrência e recuperação de acessos. Respeite também direitos/licenciamento dos jogos distribuídos.

## Instalação na Cloudflare

Pré-requisitos: Node.js 20+, conta Cloudflare, terminal com npm e Chrome Android com NFC para leitura pelo PWA.

1. No diretório do projeto, instale dependências: `npm install`.
2. Faça login: `npx wrangler login`.
3. Crie o banco: `npx wrangler d1 create midstore-nfc`.
4. Copie o ID retornado para `database_id` em `wrangler.jsonc` (substitua `SUBSTITUA_PELO_ID_D1`).
5. Instale a estrutura remota: `npm run db:remote`.
6. Defina um token longo, aleatório, de instalação **como segredo**: `npx wrangler secret put BOOTSTRAP_TOKEN`. Guarde-o até concluir a configuração inicial; não o coloque em arquivo público nem no repositório.
7. Publique tudo no mesmo domínio: `npm run deploy`.
8. Crie o administrador **somente uma vez** usando o endpoint de setup, via terminal; troque o domínio e os campos abaixo. O `Origin` deve corresponder exatamente ao domínio publicado:

```bash
curl -X POST 'https://midstore-nfc-manager.SEU_SUBDOMINIO.workers.dev/api/setup' \
  -H 'Origin: https://midstore-nfc-manager.SEU_SUBDOMINIO.workers.dev' \
  -H 'x-midstore-request: 1' \
  -H 'Content-Type: application/json' \
  --data '{"token":"SEU_TOKEN_DE_INSTALACAO","username":"admin","password":"SENHA_FORTE_COM_12_OU_MAIS_CARACTERES"}'
```

No PowerShell do Windows, execute o exemplo com `curl.exe` e adapte a quebra de linhas ou cole tudo em uma linha. Não cole senhas reais no histórico compartilhado do terminal; após a criação inicial, revogue o segredo: `npx wrangler secret delete BOOTSTRAP_TOKEN`. Não repita setup depois de criar o administrador.

9. Abra a URL do Worker, faça login como admin e crie os lojistas.
10. Na tela **Admin**, informe o nome exato do arquivo `.gba`, sem extensão (ex.: `SMA2`), clique em gerar, e grave o link retornado na sua tag, como registro NDEF de URL.
11. O lojista entra com a própria conta, lê o cartucho pelo PWA e toca em **Confirmar desbloqueio** após receber o pagamento.

### Teste do fluxo sem jogo

Crie um RG no painel. Antes de ativar, abra `/c/SEU_RG` no navegador: aparecerá “Cartucho não ativado”. No PWA, faça a consulta do RG e ative. Ao abrir `/c/SEU_RG` novamente, aparecerá “Cartucho ativado”.

### Direcionar cartuchos ativados ao seu Servidor-GBA (opcional, **ainda sem proteção das ROMs**)

Configure `GAME_BASE_URL` em `wrangler.jsonc` com a URL base onde o Servidor-GBA está hospedado, por exemplo `https://SEU_USUARIO.github.io/Servidor-GBA/` e publique de novo. O endpoint `/c/<RG>` redirecionará o cartucho ativo para `?jogo=<nome_do_jogo>`. Isso valida a ativação no link NFC mas **não bloqueia o acesso direto ao site ou às ROMs**.

Se a prioridade é impedir o acesso direto, mantenha essa variável vazia até construirmos a integração privada do emulador.

## Segurança e compatibilidade

- Esta versão usa RG aleatório de 128 bits, não UID do NFC. NFC do vendedor lê apenas o URL NDEF que você gravou. A validação do domínio no leitor é propositalmente baseada no formato da rota `/c/` para facilitar testes; antes de uso comercial, reforce a confirmação do domínio correto para evitar leitura de URLs maliciosas com RG semelhante.
- Web NFC requer HTTPS, Android com NFC ativo, Chrome compatível, permissão e clique na opção de leitura. Não há suporte direto no navegador do iPhone.
- Dados de ativação vivem no D1, não em `localStorage` ou na tag. O PWA pode abrir do cache sem rede, mas **login, consultas e ativações exigem conexão**.
- O navegador pode abrir automaticamente links NFC fora do PWA, mas isso não é um desbloqueio; apenas o servidor decide se o cartucho está ativo.
- O histórico exibe horário UTC; pode ser ajustado para o fuso de cada loja.
- As contagens do painel consideram os 100 cartuchos mais recentes (listagem limitada). Adicione paginação/consultas agregadas para produção com muitas unidades.

## Estrutura

```
public/               PWA instalável para o lojista e administrador
  index.html
  style.css
  app.js
  sw.js
  manifest.webmanifest
  icon.svg
src/worker.js         API privada, login, ativação e URL de cada cartucho
schema.sql            Tabelas do D1
wrangler.jsonc        Configuração Cloudflare
```

## v1.1 — Gerenciamento de lojistas

Na aba **Admin**, há uma lista de até 200 lojistas, com situação, data de cadastro, quantidade de cartuchos ativados e última ativação. O administrador pode bloquear/reativar contas e redefinir senhas. Bloquear ou redefinir senha revoga sessões existentes. Alterações administrativas ficam registradas na tabela `audit`.

**Não é necessário alterar o banco SQL** para atualizar da versão anterior; a funcionalidade usa as tabelas já existentes.

Para atualizar: substitua os arquivos alterados no repositório GitHub. A implantação automática do Worker deve aplicar as mudanças. Confira os logs, entre como administrador e abra a aba Admin.

**Segurança operacional:** distribua senhas temporárias em canal privado, sem compartilhar senhas em mensagens públicas; o cadastro de lojista continua reservado ao administrador. A redefinição usa campo de senha mascarado. Para produção, recomendamos troca obrigatória de senha no primeiro login e paginação acima de 200 lojistas.
