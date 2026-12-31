#lang lsl

Title is "Northwind Studio".
Subtitle is "Independent Design & Web Engineering".
Intro is "We design fast, accessible websites and digital products for small teams.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Design is "swiss-business".
Splash is "/about" showing guest.
Map title is "Site Pages".
Soundtrack is "pina-colada-cove".
Status shows Page and Service.

Include "terminal".

# Domain Models & Properties
A Page is a kind of content.
A Page has a required text called title and a unique slug called slug and a text called nav-label and a number called nav-order and a text called summary and a markdown called body and a boolean called published.

A Service is a kind of thing.
A Service has a required text called title and a unique slug called slug and a text called summary and a text called price-note and a url called link and a boolean called published.

A Proof is a kind of thing.
A Proof has a required text called quote and a text called author and a text called role and a boolean called published.

A Faq is a kind of thing.
A Faq has a required text called question and a text called answer and a boolean called published.

A ContactInfo is a kind of thing.
A ContactInfo has a text called email and a text called hours and a text called location and a boolean called published.

# Rooms & Routes
Home is a room at "/studio".
The description of Home is "Main landing section introducing Northwind Studio, featured capabilities, and navigation across site pages.".
The backdrop of Home is "motif:studio".
The visual prompt of Home is "Sunlit independent design studio desk with clean typography specimens, grid notebook, and brass lamp, minimalist editorial illustration.".
The exit east of Home is at 87, 34 size 11 by 40.
The exit north of Home is at 42, 12 size 16 by 16.

Services is a room at "/services".
Services is east of Home.
The description of Services is "Structured service offerings with clear scope, flat-rate pricing notes, and project links.".
The backdrop of Services is "motif:office".
The visual prompt of Services is "Calm studio workspace with project scope boards, performance charts, and clean wooden shelving, minimalist editorial illustration.".
The exit west of Services is at 3, 34 size 11 by 40.

About is a room at "/about".
About is north of Home.
The description of About is "Studio background, engineering principles, and direct client contact information.".
The backdrop of About is "motif:archive".
The visual prompt of About is "Quiet studio reading table with bound case studies, archival folios, and warm natural daylight, minimalist editorial illustration.".
The exit south of About is at 42, 84 size 16 by 14.

# Initial Entities & Hotspots
Home Page is a Page in Home with title "Northwind Studio" and slug "home" and nav-label "Home" and nav-order 1 and summary "Independent design and web engineering studio building fast, accessible websites for small teams." and body "## Built to Last on the Open Web\n\nNorthwind Studio partners with founders, practices, and local businesses to ship clear, durable websites without bloat.\n\n### What We Focus On\n\n- Semantic HTML, responsive typography, and WCAG AA contrast\n- Fast static and edge-rendered delivery with clean URLs\n- Maintainable content pages you control directly\n\nExplore our [[services|Services Overview]], read [[about|About]], or get in touch via [[contact|Contact]]." and published true.
The description of Home Page is "Primary studio landing page introducing Northwind Studio and core capabilities.".
The hotspot of Home Page is at 14, 24 size 16 by 16.

Website Design is a Service in Home with title "Website Design" and slug "website-design" and summary "Responsive marketing sites built for speed and accessibility." and price-note "From $2,400" and link "https://example.org/services/design" and published true.
The description of Website Design is "Custom responsive website design and front-end engineering package.".
The hotspot of Website Design is at 42, 50 size 16 by 16.

Site Pass is a thing in Home.
The description of Site Pass is "Studio editor pass unlocking local page and service editing in demo mode.".
The hotspot of Site Pass is at 66, 74 size 14 by 12.

Services Overview is a Page in Services with title "Services" and slug "services" and nav-label "Services" and nav-order 2 and summary "Fixed-scope website design, performance audits, and ongoing maintenance for small teams." and body "## Studio Services\n\nEvery engagement starts with a clear scope, plain-language milestones, and clean handoff.\n\n- **Website Design** — Custom marketing and documentation sites built for speed and accessibility.\n- **Performance Audit** — Core Web Vitals profiling, markup cleanup, and accessibility remediation.\n- **Ongoing Support** — Monthly content updates, dependency checks, and uptime monitoring.\n\nReady to discuss a project? Visit [[contact|Contact]] or return to [[home|Home]]." and published true.
The description of Services Overview is "Overview of fixed-scope web design, audit, and support offerings.".
The hotspot of Services Overview is at 22, 22 size 16 by 16.

Performance Audit is a Service in Services with title "Performance Audit" and slug "performance-audit" and summary "Core Web Vitals and accessibility tune-up." and price-note "$850 flat" and link "https://example.org/services/audit" and published true.
The description of Performance Audit is "Focused audit improving page speed, semantics, and keyboard accessibility.".
The hotspot of Performance Audit is at 48, 22 size 16 by 16.

Ongoing Support is a Service in Services with title "Ongoing Support" and slug "ongoing-support" and summary "Monthly updates, backups, and uptime monitoring." and price-note "$250/mo" and link "https://example.org/services/support" and published true.
The description of Ongoing Support is "Retainer covering routine updates, backups, and availability monitoring.".
The hotspot of Ongoing Support is at 48, 56 size 16 by 16.

About Page is a Page in About with title "About" and slug "about" and nav-label "About" and nav-order 3 and summary "Meet the independent design and engineering practice behind Northwind Studio." and body "## Independent Practice\n\nFounded in 2021, Northwind Studio works directly with clients from kickoff through launch with zero agency handoffs.\n\n### Principles\n\nWe favor durable web standards, legible typography, and lean pages that load quickly on any connection.\n\nReview our [[services|Services Overview]] or reach out on [[contact|Contact]]." and published true.
The description of About Page is "Studio background and engineering principles page.".
The hotspot of About Page is at 22, 34 size 16 by 16.

Contact Page is a Page in About with title "Contact" and slug "contact" and nav-label "Contact" and nav-order 4 and summary "Start a conversation about a new website, redesign, or performance audit." and body "## Get in Touch\n\nShare your timeline, goals, and current site address to schedule a short introductory call.\n\n- **Email:** [hello@northwind.example](mailto:hello@northwind.example)\n- **Hours:** Monday through Friday, 9:00 to 17:00\n\nReview our [[services|Services Overview]] or read [[about|About]]." and published true.
The description of Contact Page is "Direct client contact details and inquiry guidance.".
The hotspot of Contact Page is at 58, 34 size 16 by 16.

Client Proof One is a Proof in About with quote "Northwind shipped our redesigned site ahead of schedule with a 99 Lighthouse performance score." and author "Maya Lin" and role "Founder, Harbor Press" and published true.
The description of Client Proof One is "Client testimonial from Harbor Press.".

Client Proof Two is a Proof in About with quote "Clear scope, accessible markup, and zero ongoing maintenance headaches." and author "David Park" and role "Director, Alder Cooperative" and published true.
The description of Client Proof Two is "Client testimonial from Alder Cooperative.".

Timeline Faq is a Faq in Services with question "How long does a typical website engagement take?" and answer "Most fixed-scope marketing and documentation sites launch in three to four weeks from kickoff." and published true.
The description of Timeline Faq is "Typical project schedule FAQ.".

Ownership Faq is a Faq in Services with question "Who owns the finished code and content?" and answer "You own 100% of the source, copy, and static export bundle with zero vendor lock-in." and published true.
The description of Ownership Faq is "Code and content ownership FAQ.".

Studio Hours is a ContactInfo in About with email "hello@northwind.example" and hours "Monday through Friday, 9:00 to 17:00" and location "Portland, OR" and published true.
The description of Studio Hours is "Studio contact hours and location.".

# Player Initial State
The player starts in Home.
The player starts not authenticated.

# Rulebooks (Before / Check / Instead / Carry out / Report)
Before creating a Page when the player is not authenticated: refuse 401 with "Site Pass required to create pages.".
Before updating a Page when the player is not authenticated: refuse 401 with "Site Pass required to edit pages.".
Before updating a Page when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the site owner can update this page.".
Before deleting a Page when the player is not authenticated: refuse 401 with "Site Pass required to delete pages.".
Before deleting a Page when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the site owner can delete this page.".
Before creating a Service when the player is not authenticated: refuse 401 with "Site Pass required to add services.".
Before updating a Service when the player is not authenticated: refuse 401 with "Site Pass required to edit services.".
Before updating a Service when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the service owner can update this service.".
Before deleting a Service when the player is not authenticated: refuse 401 with "Site Pass required to delete services.".
Before deleting a Service when the player is authenticated and the player is not owner and the player is not admin: refuse 403 with "Only the service owner can delete this service.".
Instead of using Site Pass when the player is not authenticated:
  set authenticated to true and
  set owner to true and
  say "You tap the Site Pass. Local site editing is now unlocked.".
Instead of using Site Pass when the player is authenticated: say "Site Pass is already active. Local site editing is unlocked.".
Carry out creating a Page: create a Page and say "Added new Page to the site.".
Carry out creating a Service: create a Service and say "Added new Service offering.".
Carry out updating a Page: record revision and say "Saved revision of [title of target].".
Carry out updating a Service: record revision and say "Updated Service [title of target].".
Carry out deleting a Page: delete target and say "Removed Page from the site.".
Carry out deleting a Service: delete target and say "Removed Service from the site.".
Report examining a Page: say "Page schema verified (title, slug, nav-label, nav-order, summary, body, published).".
Report examining a Service: say "Service schema verified (title, slug, summary, price-note, link, published).".
