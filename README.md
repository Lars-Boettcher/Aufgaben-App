# Aufgaben

Einfache Aufgaben-App mit Terminen und Erinnerungen. Läuft auf PC und Handy, gleicht sich zwischen allen Geräten ab und erinnert per Push-Nachricht und E-Mail.

## Bedienung

- **Neue Aufgabe:** oben eintippen, optional Datum, Uhrzeit und Erinnerung wählen, *Hinzufügen*.
- **Erledigt:** Kreis antippen. Versehentlich? *Rückgängig* im Hinweis unten.
- **Bearbeiten oder löschen:** Aufgabe antippen.
- **Einstellungen (Zahnrad):** Push auf diesem Gerät aktivieren, E-Mail an/aus, Test-Erinnerung.

### Installieren

- **iPhone:** in Safari öffnen → *Teilen* → *Zum Home-Bildschirm*. Push funktioniert auf dem iPhone nur so (ab iOS 16.4).
- **Android (Chrome):** Menü → *App installieren*.
- **PC (Chrome/Edge):** Installieren-Symbol rechts in der Adressleiste.

## Technik

| Teil | Aufgabe | Kosten |
|---|---|---|
| GitHub Pages | stellt die App online | kostenlos |
| Supabase | Login, Speicher, Abgleich, Zeitplaner, Versand | Free Plan |
| Resend | E-Mail-Versand | Free Plan |
| Web Push | Push-Nachrichten (VAPID) | kostenlos |

Ohne Zugangsdaten in `config.js` läuft die App im **Vorschau-Modus** (Daten nur im Browser).

### Einrichtung (einmalig)

1. Supabase-Projekt anlegen, `supabase/schema.sql` ausführen.
2. Edge Function `supabase/functions/send-reminders` bereitstellen (verify_jwt = **aus**; die Funktion prüft selbst).
3. In Tabelle `app_secrets` eintragen:
   `function_url`, `cron_secret` (Zufallswert), `vapid_private_jwk`, `vapid_contact` (`mailto:…`), `resend_api_key`, `app_url`, optional `mail_from`.
4. In `config.js` `supabaseUrl`, `supabaseKey` (anon/publishable) und `vapidPublicKey` eintragen.
5. Auth → URL Configuration: Site URL = Adresse der App.

Geheime Schlüssel gehören **nur** in `app_secrets`, nie in dieses Repository.

Hinweis: Ohne eigene Domain verschickt Resend nur an die E-Mail-Adresse des Resend-Kontos. Für eine Person reicht das.
