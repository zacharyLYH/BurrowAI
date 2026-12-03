.PHONY: start stop reset logs env seed check-search

env:
	@touch apps/api/.env
	@grep -q '^AUTH_SECRET=' apps/api/.env || echo "AUTH_SECRET=$$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" >> apps/api/.env
	@node scripts/vapid.mjs
	@for key in APP_ORIGIN SMTP_HOST SMTP_PORT SMTP_USERNAME SMTP_PASSWORD SMTP_FROM VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT; do \
		grep -q "^$$key=" apps/api/.env || { echo "Missing $$key in apps/api/.env"; exit 1; }; \
	done

start: env
	docker compose up -d --build

stop:
	docker compose down

reset:
	docker compose down -v
	$(MAKE) start

logs:
	docker compose logs -f --tail=100

# Fresh stack plus two seeded burrows, wired to the LOCAL_TEST_LLM_* provider.
seed:
	$(MAKE) reset
	docker compose up -d --wait
	docker compose exec -T api node apps/api/scripts/seed-test.ts

# Is this user's search provider stored, reachable, and answering?
check-search:
	docker compose exec -T api node apps/api/scripts/check-search.ts $(EMAIL) $(PROBE)
