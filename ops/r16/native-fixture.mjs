import { fixtureSql } from '../r10/check-access.mjs';
import { remainingFixtureSql } from '../r11/check-access.mjs';
import bcrypt from 'bcrypt';
const passwordHash = await bcrypt.hash('r16-isolated-password', 4);
process.stdout.write(fixtureSql + remainingFixtureSql + `
  ALTER TABLE public.users ADD COLUMN name text, ADD COLUMN email text,
    ADD COLUMN password_hash text, ADD COLUMN role text, ADD COLUMN permissions text[],
    ADD COLUMN is_active boolean, ADD COLUMN is_sales_rep boolean,
    ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
  INSERT INTO public.users(id,amount,name,email,password_hash,role,permissions,is_active)
    VALUES (1,0,'Synthetic Manager','manager-7@example.invalid','${passwordHash}','SALES_MANAGER',ARRAY['inventory.view','inventory.project.7'],true),
           (2,0,'Synthetic Manager','manager-8@example.invalid','${passwordHash}','SALES_MANAGER',ARRAY['inventory.view','inventory.project.8'],true);
  ALTER TABLE public.buildings ADD COLUMN name text, ADD COLUMN code text;
  ALTER TABLE public.scene_3d ADD COLUMN project_id integer, ADD COLUMN building_id integer REFERENCES public.buildings(id),
    ADD COLUMN is_active boolean, ADD COLUMN created_at timestamptz, ADD COLUMN storage_path text;
  INSERT INTO public.scene_3d (id,project_id,is_active) VALUES (30,7,true),(31,8,true);
`);
