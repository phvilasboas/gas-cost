# GasCost

Aplicação web responsiva para acompanhar combustível, consumo e manutenção de um ou mais veículos. Os dados ficam persistidos em um volume do Docker.

## Login Google e cadastro automático no beta

### Vincular uma conta existente

Entre com o usuário e senha da conta que contém seus dados. Em **Perfil → Entrar com Google**, confirme sua senha atual e clique **Vincular minha conta ao Google**. Escolha a conta Google e conclua o login. O vínculo é adicionado ao mesmo ID de usuário, preservando senha, papel, veículos, abastecimentos, manutenção e permissões MCP. Não é necessário alterar credenciais ou callback no Google Console.

A operação exige sessão autenticada, origem válida, confirmação da senha, state/cookie, PKCE e ID token verificado. O fluxo é de uso único e expira em 10 minutos; a sessão original deve continuar ativa até o retorno. Logout ou troca de senha durante o processo cancela a vinculação. Não há associação automática por e-mail. O limite de convites do beta se aplica a cadastros novos, não à vinculação de uma conta existente já autenticada.

Cada usuário aceita um vínculo Google e cada identidade Google pertence a um único usuário. Se você já entrou pelo Google e criou uma conta separada, essa identidade não pode ser vinculada a outra conta por este fluxo. Nenhum dado é transferido, mesclado ou apagado para resolver conflitos. Esta versão não inclui desvinculação nem fusão de contas.

O acesso por usuário/senha continua funcionando. Login Google cria uma conta **nova**, de perfil `user`, com veículo inicial próprio; não vincula nem migra contas antigas por e-mail. A identidade é vinculada ao `sub` verificado do Google. Contas Google não possuem senha local. Para acessar os dados de uma conta antiga, continue usando seu usuário e senha.

### Configuração no Google

1. No [Google Cloud Console](https://console.cloud.google.com/), crie/selecione um projeto e configure **Google Auth Platform**: nome GasCost, contato de suporte e público externo. Para o beta, mantenha **Testing** e adicione os participantes em **Test users**, quando essa configuração estiver disponível. Configure os escopos `openid`, `email` e `profile` (nome para exibição).
2. Em **Clients**, crie um cliente OAuth do tipo **Web application**. Cadastre exatamente esta URI de redirecionamento: `https://gascost.vilasboas.it/api/auth/google/callback`.
3. O fluxo é por redirecionamento no servidor: não precisa cadastrar origem JavaScript nem habilitar APIs de Gmail/Drive. Use `vilasboas.it` como domínio autorizado se solicitado. Preencha os dados de marca/privacidade exigidos pelo console com informações reais antes da abertura pública.
4. Guarde o Client ID e o Client secret no servidor, sem enviar o segredo por chat nem incluí-lo no Git. Referências: [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) e [OAuth para aplicações web](https://developers.google.com/identity/protocols/oauth2/web-server).

No RESAN, edite `/opt/projetos/gas-cost/.env` preservando as configurações existentes:

```dotenv
GOOGLE_CLIENT_ID=seu-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=seu-client-secret
GOOGLE_BETA_EMAILS=pessoa1@gmail.com,pessoa2@gmail.com
GOOGLE_BETA_MAX_USERS=100
```

Depois execute:

```sh
cd /opt/projetos/gas-cost
chmod 600 .env
docker compose up -d --force-recreate
```

O botão **Entrar com Google** só aparece com ambas as credenciais, origem pública HTTPS e administrador já configurado. A publicação não ativa o Google sem suas credenciais. `GOOGLE_BETA_EMAILS` e `GOOGLE_BETA_MAX_USERS` são importados uma única vez no SQLite, preservando a configuração inicial. Depois da migração, edite convites e limite pelo painel; alterações nessas variáveis não sobrescrevem as escolhas do administrador. Para desativar todo login Google, remova as credenciais e recrie o container; isso não apaga contas nem encerra sessões existentes.

### Gerenciar o beta pelo painel

Como administrador, abra **Perfil → Beta por convite** para adicionar/remover e-mails, ver quem já entrou, ajustar o limite e pausar novos cadastros Google. Os convites autorizam o cadastro, mas não enviam mensagens: compartilhe o endereço do site com os participantes. Se o projeto Google exigir usuários de teste, adicione-os também no Google Console.

As alterações têm efeito imediato, inclusive nos logins Google ainda em andamento. Pausar o beta, reduzir o limite ou remover um convite não bloqueia contas existentes nem desvincula Google. O limite conta contas com Google, inclusive vínculos a usuários existentes, e só impede cadastros novos. Sem convites pendentes, ninguém novo entra. Um convite utilizado não pode criar outra conta; o status de uso permanece mesmo que o e-mail Google mude. Remover e adicionar novamente um convite é permitido.

O painel e os endpoints `/api/admin/beta` e `/api/admin/beta/invites` são exclusivos de administradores; alterações exigem origem válida e têm limite de requisições. O banco `auth.db` persiste convites/configurações e já está coberto pelo backup completo. Registros de auditoria identificam o administrador e a operação sem registrar os e-mails.

Cada login usa Authorization Code, PKCE S256, state vinculado a cookie HttpOnly/SameSite=Lax de 10 minutos, nonce e verificação criptográfica do ID token (assinatura RS256, emissor, audiência, validade e e-mail verificado). A sessão normal continua HttpOnly/SameSite=Strict. Códigos e tokens Google não são persistidos nem registrados em logs. Os estados temporários são de uso único, e tentativas têm limites por IP. O banco `auth.db` armazena a identidade e o e-mail da conta; os backups existentes já incluem essas tabelas.

O login Google também está disponível na autorização das conexões MCP e retorna ao consentimento. Autenticar com Google **não concede permissões MCP automaticamente**: o usuário ainda precisa aprovar os escopos da conexão.

O topo do painel e o consentimento MCP mostram o nome retornado no ID token Google verificado. O nome é atualizado a cada login Google; não altera o identificador interno, as permissões ou os dados da conta. Contas Google anteriores à atualização mostram “Conta Google” até o próximo login, quando o nome é obtido com o escopo `profile`. Se Google não retornar nome, mantém-se o nome anterior ou esse texto padrão. O nome é renderizado como texto, nunca como HTML.

Mantenha os caminhos `/api/auth/google/*` fora do cache Cloudflare e encaminhados pelo HAProxy. A aplicação já retorna `Cache-Control: no-store`. Após configurar, valide com um participante convidado: entrar, criar veículo inicial, sair/entrar novamente e confirmar que um e-mail não convidado não consegue criar conta. Os testes automatizados usam tokens assinados de teste; a validação real no Google depende das suas credenciais.

O painel inclui:

- cadastro e edição de abastecimentos com data, hora opcional, hodômetro e tanque completo ou parcial;
- consumo médio em km/L, custo por quilômetro e aviso de queda de rendimento;
- preço médio geral e por combustível;
- vários veículos, cada um com seu próprio histórico;
- evolução mensal e comparação com o mês anterior;
- análise de preço por posto;
- manutenção, despesas e lembretes por data ou quilometragem;
- exportação em CSV e Excel, além do backup dos dados em JSON;
- instalação no celular ou computador como aplicativo, com atalho para um novo abastecimento.

## MCP remoto com permissões por usuário

### Quilometragem independente

No painel do veículo, use **Atualizar KM**. Informe hodômetro, data, hora opcional (preenchida com a hora atual) e observação opcional. O histórico permite editar e excluir no site. Uma leitura fora da sequência cronológica exige confirmação explícita. Registros retroativos são ordenados por data, hora e criação; não substituem registros posteriores apenas por terem sido cadastrados depois.

Os alertas usam o último hodômetro informado entre abastecimentos, manutenções e registros independentes, e não o maior número. Essa quilometragem agregada é informação do veículo, também disponível para acessos MCP de manutenção sem permissão para consultar abastecimentos. O histórico e as observações independentes exigem `gascost:odometer:read`. Para cadastrar pelo MCP, autorize **`gascost:odometer:write`**, separado de `gascost:fuel:write`. Novos escopos não são concedidos automaticamente às conexões existentes.

Ferramentas: `listar_quilometragens` (leitura) e `registrar_quilometragem` (escrita). O cadastro exige `vehicleId`, `odometer`, `date` e `idempotencyKey` UUID; `time` e `notes` são opcionais. Repetições devem reutilizar a mesma chave e dados. Somente após confirmação do usuário, use `confirmInconsistent: true` para uma leitura fora da sequência. O MCP não edita nem exclui KM.

Os registros independentes atualizam a estimativa do painel, mas não entram nos ciclos de consumo medido. São persistidos no mesmo `gascost.db`; o backup JSON versão 3 inclui `odometerReadings`, e o backup completo do volume inclui também as chaves de idempotência. A migração apenas adiciona tabelas e índice, preservando os dados existentes.

### Conectar pelo ChatGPT (OAuth)

Depois de publicar esta versão, crie novamente a conexão no ChatGPT:

- Server URL: `https://gascost.vilasboas.it/mcp`
- Authentication: `OAuth`
- Client ID e Client secret: **deixe vazios** (cadastro automático do cliente público com PKCE).
- Authorization URL e Token URL: deixe vazios para descoberta automática.
- Scopes, caso sejam solicitados: `gascost:fuel:read`, `gascost:maintenance:read` e `offline_access`, um por linha.

O ChatGPT abre o login do GasCost. Entre com a conta desejada e aprove as permissões exibidas. O token pessoal não deve ser colocado no campo Client secret.

A descoberta usa `/.well-known/oauth-authorization-server` e `/.well-known/oauth-protected-resource/mcp`. Os endpoints são `/oauth/authorize`, `/oauth/register`, `/oauth/token` e `/oauth/revoke`. O HAProxy deve encaminhar esses caminhos e `/.well-known/` à aplicação; configure a Cloudflare para respeitar `Cache-Control: no-store` nesses caminhos, em `/mcp` e `/api/`.

Os códigos duram 2 minutos, exigem PKCE S256 e são de uso único. Tokens de acesso duram até 1 hora; com `offline_access`, a conexão dura até 90 dias. Clientes públicos usam renovação rotativa com detecção de reutilização. Para Gemini com `client_secret_post`, a renovação mantém o token, conforme o fluxo de persistent linking do Google, exigindo o segredo do cliente e sem estender o prazo original de 90 dias. Apenas hashes dos códigos, tokens e segredos são persistidos. A aprovação é vinculada à sessão do usuário e protegida contra CSRF. Cada usuário pode desconectar cada aplicativo em **Perfil e MCP → Aplicativos de IA**, invalidando acesso e renovação imediatamente.

O cadastro automático aceita retornos permitidos de ChatGPT, Claude e Gemini, registrados com correspondência exata. Não aceita misturar provedores, URLs arbitrárias, query, fragmentos ou credenciais na URL. O nome exibido é derivado do callback, não de `client_name` enviado pelo cliente. Não há novo container: os registros OAuth ficam no SQLite de autenticação existente. A migração adiciona colunas sem apagar registros ou ampliar permissões existentes.

### Claude e Gemini web/app (OAuth)

- Endpoint MCP: `https://gascost.vilasboas.it/mcp`. No Claude, escolha **Register automatically**, não a identidade publicada (CIMD). Callback permitido: `https://claude.ai/api/mcp/auth_callback`. [Documentação Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
- No Gemini web/app, use o cadastro automático de cliente no fluxo de aplicativo MCP personalizado. A disponibilidade depende da conta e do acesso ao Developer Mode/Connected Apps. Não é configuração do Gemini CLI. [Documentação Google](https://developers.google.com/connected-apps/mcp/oauth).
- Gemini aceita os três hosts exatos `oauth-redirect.googleusercontent.com`, `oauth-redirect-sandbox.googleusercontent.com` e `oauth-redirect-test.googleusercontent.com`, com caminhos `/r/<id>` ou `/a/<id>`; até seis retornos por cliente. O endpoint aceita `none` ou `client_secret_post` conforme o registro e publica os métodos na descoberta. O segredo é retornado somente na criação; registros confidenciais não reutilizam IDs/segredos existentes.
- PKCE S256 continua obrigatório em todos os clientes. Gemini pode omitir `resource`: nesse caso ele é fixado internamente ao único recurso GasCost `/mcp`; qualquer outro recurso explícito é rejeitado.
- Solicite explicitamente os escopos necessários, incluindo `gascost:odometer:read` para estimativas com KM independente e `offline_access` para renovação. Escrita só é concedida se solicitada e aprovada. Cada login autoriza apenas os dados da conta GasCost usada; revogação e troca de senha preservam o isolamento.
- Testes automatizados simulam registro, login, consentimento, PKCE, troca de código, MCP e revogação para ambos os provedores. A conexão final nas contas Claude/Gemini deve ser feita pelo usuário.

### Tokens pessoais para outros clientes

O GasCost disponibiliza um servidor MCP Streamable HTTP em:

```text
https://gascost.vilasboas.it/mcp
```

Ele permite que clientes de IA consultem veículos, abastecimentos, resumos, ciclos de consumo, postos e manutenções. Com autorização explícita `gascost:fuel:write`, também permite criar abastecimentos. Não permite editar ou excluir registros, nem acessar senhas ou sessões.

Para escrita com token pessoal, marque **Cadastrar abastecimentos** ao criar um novo token em Perfil e MCP. Essa opção fica desmarcada por padrão. Para OAuth, solicite explicitamente `gascost:fuel:write` nos escopos e aprove o consentimento no GasCost. Conexões existentes precisam de uma nova autorização; renovar um token antigo não concede escrita. Sem escopos explícitos, OAuth permanece somente leitura.

A ferramenta `registrar_abastecimento` exige veículo, data, combustível, litros, valor total, indicação de tanque completo e `idempotencyKey` UUID. Hora, hodômetro, posto e observação são opcionais. Confirme os dados com o usuário antes de gravar. Reutilize a mesma chave e os mesmos dados ao repetir uma solicitação por falha de rede; use nova chave apenas para um novo abastecimento. O banco impede duplicidade da mesma chave por usuário, inclusive após reiniciar o container. Chaves reutilizadas com dados diferentes são rejeitadas. Cada usuário só pode gravar nos próprios veículos.

Cada usuário cria o próprio token em **Perfil e MCP**. O token é mostrado uma única vez, armazenado apenas como hash no SQLite e deve ser enviado pelo cliente MCP em todas as requisições:

```text
Authorization: Bearer SEU_TOKEN_PESSOAL
```

Nunca coloque o token na URL nem reutilize `BOOTSTRAP_TOKEN`, usuário ou senha do painel. Cada token possui validade, permissões selecionadas e revogação independente. As consultas são sempre limitadas aos veículos pertencentes ao usuário que criou o token.

Ferramentas disponíveis:

- `listar_veiculos`
- `listar_abastecimentos`
- `obter_resumo_combustivel`
- `analisar_consumo`
- `analisar_postos`
- `listar_manutencoes`
- `registrar_abastecimento` (somente com `gascost:fuel:write`)

Cada consulta aceita somente parâmetros validados, possui limites de resultados e é registrada no log sem gravar o conteúdo retornado. As permissões podem liberar separadamente combustível/análises e manutenções.

No primeiro acesso, a aplicação solicitará a criação da conta administradora. O administrador pode criar outros perfis em **Perfil e MCP**. Cada usuário possui dados e tokens MCP isolados. Usuários, senhas protegidas, sessões e hashes dos tokens ficam no SQLite `/app/data/auth.db`. Os veículos, abastecimentos e manutenções ficam no SQLite `/app/data/gascost.db`. Ambos permanecem no mesmo volume e no mesmo container.

Na primeira inicialização desta versão, todos os dados preexistentes são atribuídos automaticamente à conta administradora mais antiga. Novos usuários recebem um veículo inicial vazio e não conseguem consultar, alterar ou exportar registros de outra conta.

Ao iniciar a nova versão pela primeira vez, os abastecimentos que já existirem em `/app/data/fuel.json` serão importados automaticamente para o SQLite. O arquivo antigo é preservado e a importação não se repete.

## Executar com Docker

Backup automático diário no host, com retenção de 30 dias: veja [instalação, verificação e restauração](deploy/BACKUP.md). O agendamento precisa ser instalado uma vez no RESAN depois de sincronizar o projeto.

Crie o token usado somente para proteger a configuração da primeira conta:

```bash
cp .env.example .env
openssl rand -base64 32
```

Copie o valor gerado para `BOOTSTRAP_TOKEN` no arquivo `.env`. Em seguida:

```bash
docker compose up --build -d
```

A aplicação escuta somente em `127.0.0.1:3004` e espera ser acessada externamente por [https://gascost.vilasboas.it](https://gascost.vilasboas.it), através do HAProxy. No primeiro acesso, informe também o token definido no `.env`.

Para encerrar:

```bash
docker compose down
```

O comando acima preserva os dados. Para também remover todos os registros, use `docker compose down -v`.

### Uso em um domínio com HTTPS

Os controles de produção já estão ativos no `compose.yaml`: cookie exclusivo para HTTPS, validação do domínio e da origem, suporte ao IP encaminhado pelo proxy, porta local e privilégios reduzidos do container.

Um trecho de referência para o HAProxy está em `deploy/haproxy-gascost.cfg`. Incorpore as regras compatíveis ao `haproxy.cfg` do host e valide a configuração antes de recarregá-lo.

Depois de criar a conta administradora, você pode apagar `BOOTSTRAP_TOKEN` do `.env` e recriar o container. A conta e os dados continuarão preservados no volume.

## Desenvolvimento local

Requer Node.js 22.13 ou superior. Instale as dependências com `npm ci`.

Para executar fora do container, as variáveis de produção devem ser ajustadas ou removidas, pois o domínio publicado e o cookie HTTPS não funcionam em uma URL HTTP local.

```bash
npm run dev
```

Testes:

```bash
npm test
```

## Endurecimento de segurança (dezembro de 2026)

- Login: até 10 tentativas por IP e 20 por conta em 15 minutos, contando antes da validação. No máximo duas verificações scrypt simultâneas; excesso retorna 429. Os contadores da aplicação são locais ao processo e reiniciam com ele; mantenha também o limite do proxy.
- Trocar a senha revoga todas as sessões, tokens pessoais MCP e autorizações OAuth daquele usuário, inclusive renovação e consentimentos pendentes. Conecte novamente os clientes após a troca.
- OAuth: cadastro limitado a 10 tentativas por IP em 15 minutos, 200 clientes e retornos de até 512 caracteres. Cadastros com mais de 30 dias, sem autorizações ativas nem consentimento pendente, são removidos ao registrar um novo cliente.
- CSV neutraliza prefixos de fórmulas. Requisições com URL inválida retornam 400 sem encerrar o processo.
- Logs estruturados registram resultado de login, alterações de conta e revogação por troca de senha, sem senhas, cookies ou tokens. Configure retenção e alertas no host conforme a operação.
- Restrinja `.env` e cópias como `.env.old` a modo 600. Bancos e arquivos de configuração não devem entrar no Git. Caso um segredo tenha sido acessado por terceiros, restrinja o arquivo e rotacione a credencial; mudar permissão não desfaz exposição anterior.
- Use `deploy/haproxy-gascost.cfg` como referência: IP do usuário validado apenas quando vem de redes Cloudflare, limites independentes de autenticação e MCP, e `/health` não público. Não substitua a configuração inteira de um proxy que atende outros sites.
# Estimativa com quilometragem independente

No MCP, `analisar_consumo` retorna `estimativa` separada dos ciclos medidos (ou `null` se não houver estimativa no período). Exige `gascost:fuel:read`; para incluir KM independente, autorize também `gascost:odometer:read`. O campo `incluiKmIndependente` informa se essa permissão está presente. Sem litros, os indicadores de km/L e custo/km são `null`. Os filtros consideram a data da estimativa do ciclo atualmente aberto.

Outros clientes compatíveis com MCP Streamable HTTP podem usar `https://gascost.vilasboas.it/mcp` com `Authorization: Bearer <token pessoal>`, criado em Perfil e MCP. Use um token por integração com as permissões necessárias. O OAuth aceita os callbacks documentados acima para ChatGPT, Claude e Gemini.

O painel usa os registros independentes de KM para atualizar a distância do ciclo aberto, somando somente os abastecimentos anteriores à leitura. Sem litros no intervalo, mostra apenas a distância. A estimativa não mede o combustível restante no tanque. Ao completar com hodômetro, o ciclo é fechado pelos abastecimentos; as leituras independentes nunca entram na média real.
