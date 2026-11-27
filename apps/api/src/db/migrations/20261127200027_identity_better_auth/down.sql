-- Reverts identity_better_auth: drops the identity tables this migration creates.
-- It does NOT restore the old user, member and api_token shapes, nor drop the organization.logo and
-- organization.metadata columns or the user/member column changes. Old code cannot run on this schema after the down.
DROP TABLE "device_code";
DROP TABLE "verification";
DROP TABLE "two_factor";
DROP TABLE "session";
DROP TABLE "account";
DROP TABLE "invitation";
DROP TABLE "organization_role";
