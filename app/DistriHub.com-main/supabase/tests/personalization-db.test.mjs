import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
const db=new PGlite();
const sql=(s,args=[])=>db.query(s,args);
const read=p=>readFile(new URL(p,import.meta.url),'utf8');
let owner,other,branch,closedBranch,product;
before(async()=>{
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon,authenticated;
    CREATE SCHEMA partner_subscription_private;
    CREATE FUNCTION public.partner_has_saas_access(company uuid,feature text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid()=company AND current_setting('test.branding',true)='true' $$;
    CREATE TABLE store_settings_v2(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid UNIQUE NOT NULL,logo_url text,primary_color text DEFAULT '#3193e5',nav_color text DEFAULT '#0f2747',internal_notice text,updated_at timestamptz,banner_url text,warranty_terms text,receipt_footer_text text,show_logo_on_receipt boolean DEFAULT true,show_cnpj_on_receipt boolean DEFAULT true,catalog_slug text,catalog_enabled boolean DEFAULT false,catalog_oos_behavior text,social_facebook text,social_instagram text,social_whatsapp text,business_hours text,created_at timestamptz DEFAULT now(),service_warranty_terms text);
    ALTER TABLE store_settings_v2 ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_settings ON store_settings_v2 TO authenticated USING(user_id=auth.uid()) WITH CHECK(user_id=auth.uid());
    GRANT SELECT,INSERT,UPDATE ON store_settings_v2 TO authenticated;
    CREATE VIEW partner_store_settings WITH(security_invoker=true) AS SELECT * FROM store_settings_v2;
    GRANT SELECT ON partner_store_settings TO authenticated;
    CREATE TABLE partner_profiles(id uuid PRIMARY KEY,business_name text,account_name text);
    CREATE TABLE partner_branches(id uuid PRIMARY KEY,user_id uuid,name text,address text,is_active boolean);
    CREATE TABLE partner_products(id uuid PRIMARY KEY,user_id uuid,branch_id uuid,name text,sale_price numeric,wholesale_price numeric,image_url text,stock integer,category text,sku text,is_service boolean,created_at timestamptz DEFAULT now());`);
  await db.exec(await read('./fixtures/branding_guard_production.sql'));
  await db.exec('CREATE TRIGGER branding BEFORE INSERT OR UPDATE ON store_settings_v2 FOR EACH ROW EXECUTE FUNCTION partner_subscription_private.guard_branding()');
  await db.exec(await read('../migrations/20261009194603_expand_store_personalization.sql'));
});
after(()=>db.close());
async function login(id,role='authenticated',branding=false){
  await db.exec('RESET ROLE');
  await sql("SELECT set_config('test.uid',$1,false),set_config('test.branding',$2,false)",[id??'',String(branding)]);
  await db.exec(`SET ROLE ${role}`);
}
beforeEach(async()=>{
  await login(null,'postgres');
  await db.exec('TRUNCATE store_settings_v2,partner_profiles,partner_branches,partner_products');
  [owner,other,branch,closedBranch,product]=Array.from({length:5},()=>randomUUID());
  await sql("INSERT INTO partner_profiles VALUES($1,'Loja teste','Loja'),($2,'Outra loja','Outra')",[owner,other]);
  await sql("INSERT INTO partner_branches VALUES($1,$3,'Centro','Rua exemplo',true),($2,$3,'Fechada','Outro endereço',false)",[branch,closedBranch,owner]);
  await sql("INSERT INTO partner_products(id,user_id,branch_id,name,sale_price,wholesale_price,stock,sku,is_service) VALUES($1,$2,$3,'Produto',100,55,10,'001',false),($4,$2,$5,'Não publicar',100,50,10,'002',false)",[product,owner,branch,randomUUID(),closedBranch]);
  await sql("INSERT INTO store_settings_v2(user_id,catalog_slug,catalog_enabled,internal_notice,personalization) VALUES($1,'loja-teste',true,'Segredo interno',$3::jsonb),($2,'desativada',false,'Outro segredo','{}')",[owner,other,JSON.stringify({receipt:{header_text:'Texto privado'},panel:{text_size:'large'},catalog:{welcome_message:'Bem-vindo!',whatsapp_phone:'11999999999',secret_key:'Não publicar'}})]);
});
test('receipt options save on the basic plan while visual options keep the Enterprise restriction',async()=>{
  await login(owner);
  await sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{receipt}','{\"paper_width\":\"58\",\"font_size\":14}') WHERE user_id=$1",[owner]);
  await assert.rejects(sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{panel}','{\"density\":\"compact\"}') WHERE user_id=$1",[owner]),/Enterprise/);
  await login(owner,'authenticated',true);
  await sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{panel}','{\"density\":\"compact\"}') WHERE user_id=$1",[owner]);
  const settings=(await sql('SELECT personalization FROM partner_store_settings WHERE user_id=$1',[owner])).rows[0].personalization;
  assert.equal(settings.receipt.paper_width,'58');
  assert.equal(settings.panel.density,'compact');
});
test('public catalog reads only enabled stores and approved fields, with private base tables still inaccessible',async()=>{
  await login(null,'anon');
  const data=(await sql("SELECT read_public_store_catalog('loja-teste') AS data")).rows[0].data;
  assert.equal(data.products.length,1);
  assert.equal(data.products[0].id,product);
  assert.equal(data.settings.catalog_preferences.welcome_message,'Bem-vindo!');
  const content=JSON.stringify(data);
  for(const hidden of ['internal_notice','Segredo interno','Texto privado','secret_key','wholesale_price','user_id','Não publicar']) assert.ok(!content.includes(hidden),hidden);
  assert.equal((await sql("SELECT read_public_store_catalog('desativada') AS data")).rows[0].data,null);
  await assert.rejects(sql('SELECT * FROM store_settings_v2'),/permission denied/);
  await assert.rejects(sql("UPDATE store_settings_v2 SET personalization='{}'"),/permission denied/);
});
test('public branch lookup scopes products and does not show inactive or unknown branches',async()=>{
  await login(null,'anon');
  const data=(await sql("SELECT read_public_store_catalog('loja-teste','Centro') AS data")).rows[0].data;
  assert.equal(data.branch.id,branch);
  assert.equal(data.products.length,1);
  assert.equal((await sql("SELECT read_public_store_catalog('loja-teste','Fechada') AS data")).rows[0].data.products.length,0);
  assert.equal((await sql("SELECT read_public_store_catalog('loja-teste','Desconhecida') AS data")).rows[0].data.products.length,0);
});
test('legacy settings trigger loses service terms and returning; migration restores atomic upsert and preserves unrelated fields',async()=>{
  await login(null,'postgres');
  await db.exec(`CREATE SCHEMA IF NOT EXISTS private;
    CREATE FUNCTION private.store_settings_v2_before_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
    BEGIN IF EXISTS(SELECT 1 FROM public.store_settings_v2 WHERE user_id=NEW.user_id) THEN
      UPDATE public.store_settings_v2 SET logo_url=NEW.logo_url,primary_color=NEW.primary_color,nav_color=NEW.nav_color,internal_notice=NEW.internal_notice,
        updated_at=coalesce(NEW.updated_at,now()),banner_url=NEW.banner_url,warranty_terms=NEW.warranty_terms,receipt_footer_text=NEW.receipt_footer_text,
        show_logo_on_receipt=NEW.show_logo_on_receipt,show_cnpj_on_receipt=NEW.show_cnpj_on_receipt,catalog_slug=NEW.catalog_slug,catalog_enabled=NEW.catalog_enabled,
        catalog_oos_behavior=NEW.catalog_oos_behavior,social_facebook=NEW.social_facebook,social_instagram=NEW.social_instagram,social_whatsapp=NEW.social_whatsapp,business_hours=NEW.business_hours
      WHERE user_id=NEW.user_id; RETURN NULL; END IF; RETURN NEW; END$$;
    CREATE TRIGGER store_settings_v2_before_insert BEFORE INSERT ON store_settings_v2 FOR EACH ROW EXECUTE FUNCTION private.store_settings_v2_before_insert();`);
  await login(owner,'authenticated',true);
  const save=()=>sql(`INSERT INTO store_settings_v2(user_id,service_warranty_terms,personalization) VALUES($1,$2,$3::jsonb)
    ON CONFLICT(user_id) DO UPDATE SET service_warranty_terms=excluded.service_warranty_terms,personalization=excluded.personalization RETURNING *`,[owner,'Garantia\nCondições',JSON.stringify({receipt:{font_size:14}})]);
  assert.equal((await save()).rows.length,0);
  assert.equal((await sql('SELECT service_warranty_terms FROM store_settings_v2 WHERE user_id=$1',[owner])).rows[0].service_warranty_terms,null);
  await login(null,'postgres');
  await db.exec(await read('../migrations/20261022211858_fix_store_settings_save_return.sql'));
  await sql("UPDATE store_settings_v2 SET warranty_terms='Garantia de produtos',catalog_slug='loja-teste',internal_notice='Preservar aviso' WHERE user_id=$1",[owner]);
  await login(owner,'authenticated',true);
  for(let i=0;i<2;i++){
    const result=(await save()).rows[0];assert.equal(result.service_warranty_terms,'Garantia\nCondições');assert.equal(result.personalization.receipt.font_size,14);
    assert.equal(result.warranty_terms,'Garantia de produtos');assert.equal(result.catalog_slug,'loja-teste');assert.equal(result.internal_notice,'Preservar aviso');
  }
  await login(owner); // A normal UPDATE of the OS term needs no Enterprise branding changes.
  assert.equal((await sql("UPDATE store_settings_v2 SET service_warranty_terms='Outro termo' WHERE user_id=$1 RETURNING service_warranty_terms",[owner])).rows[0].service_warranty_terms,'Outro termo');
  await login(other,'authenticated',true);
  assert.equal((await sql("UPDATE store_settings_v2 SET service_warranty_terms='Não autorizado' WHERE user_id=$1 RETURNING id",[owner])).rows.length,0);
});

test('personalization remains isolated by owner and rejects non-object preferences',async()=>{
  await login(other,'authenticated',true);
  assert.equal((await sql('SELECT * FROM partner_store_settings WHERE user_id=$1',[owner])).rows.length,0);
  assert.equal((await sql("UPDATE store_settings_v2 SET personalization='{}' WHERE user_id=$1 RETURNING id",[owner])).rows.length,0);
  await login(owner,'authenticated',true);
  await assert.rejects(sql("UPDATE store_settings_v2 SET personalization='[]' WHERE user_id=$1",[owner]),/check constraint/);
  await login(null,'authenticated');
  await assert.rejects(sql("SELECT read_public_store_catalog('loja-teste')"),/Não autenticado/);
});

test('professional accounts can save supported themes alongside receipt and logo but cannot alter advanced panel settings', async () => {
  await login(null, 'postgres');
  await db.exec(`CREATE OR REPLACE FUNCTION public.partner_has_saas_access(company uuid, feature text)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT auth.uid() = company AND (feature = 'personalizacao_basica'
      OR (feature = 'personalizacao_profissional' AND current_setting('test.branding', true) = 'true'))
    $$;`);
  await db.exec(await read('../migrations/20261201060938_professional_panel_theme.sql'));
  const saveTheme = theme => sql(`UPDATE store_settings_v2 SET
    personalization=jsonb_set(personalization,'{panel,theme}',to_jsonb($2::text)),
    logo_url='https://example.com/logo.png',receipt_footer_text='Obrigado!'
    WHERE user_id=$1 RETURNING personalization, logo_url, receipt_footer_text`, [owner, theme]);
  await login(owner);
  await assert.rejects(saveTheme('white'), /Enterprise/);
  await login(owner, 'authenticated', true);
  for (const theme of ['white', 'blue-glass', 'default']) {
    const { rows: [row] } = await saveTheme(theme);
    assert.deepEqual(row.personalization.panel, { theme, text_size: 'large' });
    assert.equal(row.logo_url, 'https://example.com/logo.png');
    assert.equal(row.receipt_footer_text, 'Obrigado!');
  }
  await assert.rejects(saveTheme('unsupported'), /Tema do painel inválido/);
  await assert.rejects(sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{panel}','{\"theme\":\"white\"}') WHERE user_id=$1", [owner]), /Enterprise/);
  await assert.rejects(sql("UPDATE store_settings_v2 SET personalization=personalization-'catalog' WHERE user_id=$1", [owner]), /Enterprise/);
});

test('basic-plan owner can save the operational PDV mode without changing visual settings; other accounts cannot', async () => {
  await login(owner);
  const before=(await sql('SELECT personalization FROM store_settings_v2 WHERE user_id=$1',[owner])).rows[0].personalization;
  for(const mode of [true,false]){
    const result=await sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{pdv_separate_repeated_products}',to_jsonb($2::boolean)) WHERE user_id=$1 RETURNING personalization",[owner,mode]);
    assert.deepEqual(result.rows[0].personalization,{...before,pdv_separate_repeated_products:mode});
  }
  await assert.rejects(sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{pdv}',$2::jsonb) WHERE user_id=$1",[owner,JSON.stringify({barcode_scanner_enabled:false})]),/Enterprise/);
  await login(other);
  assert.equal((await sql("UPDATE store_settings_v2 SET personalization=jsonb_set(personalization,'{pdv_separate_repeated_products}','true') WHERE user_id=$1 RETURNING id",[owner])).rows.length,0);
});
