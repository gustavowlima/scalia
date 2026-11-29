ALTER TABLE "registration_token" ADD COLUMN "vm_id" uuid REFERENCES "vm"("id");
