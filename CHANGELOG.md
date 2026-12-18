# [1.41.0](https://github.com/Kaycee276/Chesster/compare/v1.40.0...v1.41.0) (2026-12-13)


### Bug Fixes

* **ci:** rustfmt, patch new advisories, serve Lighthouse via vite preview ([1f92100](https://github.com/Kaycee276/Chesster/commit/1f92100e8c6925d1fd5799f1c3a0b967baf8b370))
* **contracts:** clear clippy -D warnings in escrow ([6c8cfb0](https://github.com/Kaycee276/Chesster/commit/6c8cfb08b4c3296c5a1c3dbb412e1231957a8353))
* **frontend:** pause toast countdown on keyboard focus ([#777](https://github.com/Kaycee276/Chesster/issues/777)) ([8c46e5e](https://github.com/Kaycee276/Chesster/commit/8c46e5ec877dc5dafb0cfb6b6a19ea630c98cbd3))
* harden bot inputs and tournament coverage with CI gates ([#773](https://github.com/Kaycee276/Chesster/issues/773)) ([94f2462](https://github.com/Kaycee276/Chesster/commit/94f24627de9b61d6273e37d00aff8aacd6fba98e)), closes [#765](https://github.com/Kaycee276/Chesster/issues/765) [#764](https://github.com/Kaycee276/Chesster/issues/764) [#763](https://github.com/Kaycee276/Chesster/issues/763) [#762](https://github.com/Kaycee276/Chesster/issues/762)
* protect wallet login and match connections and delay fee updates ([#719](https://github.com/Kaycee276/Chesster/issues/719)) ([a05fbc6](https://github.com/Kaycee276/Chesster/commit/a05fbc66172549c4775b536d07ee7b5733b6dfc3))
* restore builds and test suites on dev ([a7824fe](https://github.com/Kaycee276/Chesster/commit/a7824fe3d89026ffe186d400894136f1aca0c4ad)), closes [#668](https://github.com/Kaycee276/Chesster/issues/668)
* **tournament:** clamp bracket zoom and follow the pointer ([#755](https://github.com/Kaycee276/Chesster/issues/755)) ([#778](https://github.com/Kaycee276/Chesster/issues/778)) ([10ead5c](https://github.com/Kaycee276/Chesster/commit/10ead5c730df6a85f7fd221d9aa9d3c8e0cbf68f))


### Features

* 24h volume analytics, tournament payout escrow, monotonic timer test, FEN validation ([#735](https://github.com/Kaycee276/Chesster/issues/735)) ([965cd6a](https://github.com/Kaycee276/Chesster/commit/965cd6a3026668a195632dea72b6645d46539c75)), closes [#641](https://github.com/Kaycee276/Chesster/issues/641) [#640](https://github.com/Kaycee276/Chesster/issues/640) [#582](https://github.com/Kaycee276/Chesster/issues/582) [#639](https://github.com/Kaycee276/Chesster/issues/639)
* add offline play, accessible board and safe move archival ([#775](https://github.com/Kaycee276/Chesster/issues/775)) ([6ef605e](https://github.com/Kaycee276/Chesster/commit/6ef605e4ccb579c2ad4b1c92c96552edd6e8dfb3)), closes [#761](https://github.com/Kaycee276/Chesster/issues/761) [#760](https://github.com/Kaycee276/Chesster/issues/760) [#759](https://github.com/Kaycee276/Chesster/issues/759) [#758](https://github.com/Kaycee276/Chesster/issues/758)
* add puzzle ETag caching, websocket stress test, wallet session recovery, and tournament refund pipeline ([#769](https://github.com/Kaycee276/Chesster/issues/769)) ([c7422be](https://github.com/Kaycee276/Chesster/commit/c7422be5c72209092a4461e19d954c0b43f6d8b8)), closes [#740](https://github.com/Kaycee276/Chesster/issues/740) [#716](https://github.com/Kaycee276/Chesster/issues/716) [#714](https://github.com/Kaycee276/Chesster/issues/714) [#712](https://github.com/Kaycee276/Chesster/issues/712)
* add replay backups and adaptive puzzle training ([#717](https://github.com/Kaycee276/Chesster/issues/717)) ([ef6b26d](https://github.com/Kaycee276/Chesster/commit/ef6b26dad0de3d36a1adf444546b8e09cfd60830))
* add spectator delay and chess personalization ([#774](https://github.com/Kaycee276/Chesster/issues/774)) ([6716fca](https://github.com/Kaycee276/Chesster/commit/6716fca1b63100a492b5dbcf6ead36aa1e608b79)), closes [#756](https://github.com/Kaycee276/Chesster/issues/756) [#754](https://github.com/Kaycee276/Chesster/issues/754) [#752](https://github.com/Kaycee276/Chesster/issues/752) [#751](https://github.com/Kaycee276/Chesster/issues/751)
* **analysis:** add board editor for custom positions ([#757](https://github.com/Kaycee276/Chesster/issues/757)) ([#779](https://github.com/Kaycee276/Chesster/issues/779)) ([2176f64](https://github.com/Kaycee276/Chesster/commit/2176f644367c395558e13c3bb3a5829d49df3bf3))
* antiCheat tactical flags, matchmaking streams, escrow idempotency, clock a11y ([#724](https://github.com/Kaycee276/Chesster/issues/724)) ([497c628](https://github.com/Kaycee276/Chesster/commit/497c6282e52c72a2aa0b76b499d5f9e3903bc9cf)), closes [#646](https://github.com/Kaycee276/Chesster/issues/646) [#643](https://github.com/Kaycee276/Chesster/issues/643) [#644](https://github.com/Kaycee276/Chesster/issues/644) [#645](https://github.com/Kaycee276/Chesster/issues/645)
* **chat:** implement profanity filter, char truncation, and duplicate spam limiter ([#801](https://github.com/Kaycee276/Chesster/issues/801)) ([ad39c9c](https://github.com/Kaycee276/Chesster/commit/ad39c9c5a3ab7c02fe8219c6550762e99ff30d66))
* disconnect grace scheduler, webhook HMAC verification, escrow cancel events and wager limit tests ([#686](https://github.com/Kaycee276/Chesster/issues/686)) ([16beb87](https://github.com/Kaycee276/Chesster/commit/16beb87511a8ce44e37504d1ad2cea8c0697678c)), closes [#580](https://github.com/Kaycee276/Chesster/issues/580) [#581](https://github.com/Kaycee276/Chesster/issues/581) [#580](https://github.com/Kaycee276/Chesster/issues/580) [#637](https://github.com/Kaycee276/Chesster/issues/637) [#638](https://github.com/Kaycee276/Chesster/issues/638)
* **escrow,ci:** add token recovery, fee event, match pagination, and Lighthouse audit ([#768](https://github.com/Kaycee276/Chesster/issues/768)) ([41ec5a9](https://github.com/Kaycee276/Chesster/commit/41ec5a9e315f9413d3f7b23843abfcbe73ffe91b))
* **escrow,security:** automated dlq retry worker and signed audit trail export ([#748](https://github.com/Kaycee276/Chesster/issues/748), [#749](https://github.com/Kaycee276/Chesster/issues/749)) ([#776](https://github.com/Kaycee276/Chesster/issues/776)) ([c9b0c08](https://github.com/Kaycee276/Chesster/commit/c9b0c085a25afd8db64e64a7673121246f33e3db))
* **frontend:** add keyboard shortcuts helper to live games ([#750](https://github.com/Kaycee276/Chesster/issues/750)) ([#780](https://github.com/Kaycee276/Chesster/issues/780)) ([4bfca02](https://github.com/Kaycee276/Chesster/commit/4bfca02669379853dd563d9a6125373f4da3ab5c))
* **frontend:** CAPS accuracy score, mobile drawer layout, and eval bar orientation flip (closes [#683](https://github.com/Kaycee276/Chesster/issues/683), [#684](https://github.com/Kaycee276/Chesster/issues/684), [#695](https://github.com/Kaycee276/Chesster/issues/695)) ([#766](https://github.com/Kaycee276/Chesster/issues/766)) ([29e7b16](https://github.com/Kaycee276/Chesster/commit/29e7b161ae2210294383534956b7c4be42fbc919))
* historical match seed generator and interactive engine analysis controls (closes [#795](https://github.com/Kaycee276/Chesster/issues/795), closes [#796](https://github.com/Kaycee276/Chesster/issues/796)) ([#803](https://github.com/Kaycee276/Chesster/issues/803)) ([e81efbe](https://github.com/Kaycee276/Chesster/commit/e81efbe1f22cfab757f1ea53a72254b100b0d46f))
* implement ACPL profiling, Redis metrics, correlation ID middleware, and escrow tiered fee discounts ([#767](https://github.com/Kaycee276/Chesster/issues/767)) ([71546da](https://github.com/Kaycee276/Chesster/commit/71546dae20166de44f805027f51dcf6bc20b178e)), closes [#481](https://github.com/Kaycee276/Chesster/issues/481) [#564](https://github.com/Kaycee276/Chesster/issues/564) [#487](https://github.com/Kaycee276/Chesster/issues/487) [#496](https://github.com/Kaycee276/Chesster/issues/496)
* implement backend and contracts enhancements for chess platform ([#730](https://github.com/Kaycee276/Chesster/issues/730)) ([c70d8ab](https://github.com/Kaycee276/Chesster/commit/c70d8ab02f3f75a818522fd17430bfd68823116c)), closes [#689](https://github.com/Kaycee276/Chesster/issues/689) [#688](https://github.com/Kaycee276/Chesster/issues/688) [#682](https://github.com/Kaycee276/Chesster/issues/682) [#681](https://github.com/Kaycee276/Chesster/issues/681)
* implement backend enhancements for bot, escrow, webhook, and socket services ([#720](https://github.com/Kaycee276/Chesster/issues/720)) ([add3f1a](https://github.com/Kaycee276/Chesster/commit/add3f1a57403746e88586fb7b4e6cefd94ff532d)), closes [#704](https://github.com/Kaycee276/Chesster/issues/704) [#703](https://github.com/Kaycee276/Chesster/issues/703) [#702](https://github.com/Kaycee276/Chesster/issues/702) [hi#frequency](https://github.com/hi/issues/frequency) [#701](https://github.com/Kaycee276/Chesster/issues/701)
* implement stellar wave enhancements for all 4 assigned issues ([#726](https://github.com/Kaycee276/Chesster/issues/726)) ([9bc0bd1](https://github.com/Kaycee276/Chesster/commit/9bc0bd134f2806b4898376f2cfb023c25f1c2cd2)), closes [#06D6A0](https://github.com/Kaycee276/Chesster/issues/06D6A0) [#680](https://github.com/Kaycee276/Chesster/issues/680) [#679](https://github.com/Kaycee276/Chesster/issues/679) [#678](https://github.com/Kaycee276/Chesster/issues/678) [#677](https://github.com/Kaycee276/Chesster/issues/677)
* implement stellar wave enhancements for all 4 assigned issues ([#727](https://github.com/Kaycee276/Chesster/issues/727)) ([52eb84e](https://github.com/Kaycee276/Chesster/commit/52eb84e2d93efbbfbd35260b5825683d8f26efc4))
* implement stellar wave enhancements for all 4 assigned issues ([#729](https://github.com/Kaycee276/Chesster/issues/729)) ([27d9b12](https://github.com/Kaycee276/Chesster/commit/27d9b12c65dc72660565d2c37328fa5276e86d6d)), closes [#691](https://github.com/Kaycee276/Chesster/issues/691) [#696](https://github.com/Kaycee276/Chesster/issues/696) [#698](https://github.com/Kaycee276/Chesster/issues/698) [#700](https://github.com/Kaycee276/Chesster/issues/700)
* implement stellar wave enhancements for all 4 assigned issues ([#731](https://github.com/Kaycee276/Chesster/issues/731)) ([972f560](https://github.com/Kaycee276/Chesster/commit/972f560c5b38c61833422e221c07ea15ab944573))
* implement stellar wave enhancements for all 4 assigned issues ([#732](https://github.com/Kaycee276/Chesster/issues/732)) ([edee5de](https://github.com/Kaycee276/Chesster/commit/edee5dea6f36fbc1422db920f6d5236c65e43524)), closes [hi#rated](https://github.com/hi/issues/rated)
* improve quick chat analysis move retention and PGN validation ([#718](https://github.com/Kaycee276/Chesster/issues/718)) ([e7d62e9](https://github.com/Kaycee276/Chesster/commit/e7d62e98fa7615add9dfed5704ce74ef6b44c147))
* matchmaking stress tests, escrow security model, audit gate, wasm size report ([#734](https://github.com/Kaycee276/Chesster/issues/734)) ([e3301c2](https://github.com/Kaycee276/Chesster/commit/e3301c297f27527b6d023f282b19446b60840483)), closes [#586](https://github.com/Kaycee276/Chesster/issues/586) [#587](https://github.com/Kaycee276/Chesster/issues/587) [#635](https://github.com/Kaycee276/Chesster/issues/635) [#636](https://github.com/Kaycee276/Chesster/issues/636)
* **metrics,ci:** export matchmaking metrics and enforce bundle size budgets (closes [#544](https://github.com/Kaycee276/Chesster/issues/544), [#659](https://github.com/Kaycee276/Chesster/issues/659)) ([#733](https://github.com/Kaycee276/Chesster/issues/733)) ([0087ee5](https://github.com/Kaycee276/Chesster/commit/0087ee5f74639d2ef65ccd9b91bd88dabfcef65a))
* move burst anti-cheat, drag snap preview, toast countdown, ELO percentile ([#723](https://github.com/Kaycee276/Chesster/issues/723)) ([645e468](https://github.com/Kaycee276/Chesster/commit/645e468b83d67cc3ccbb4ceea7ae889dde2d46e2))
* stellar wave enhancements for four assigned issues ([#770](https://github.com/Kaycee276/Chesster/issues/770)) ([a5e8884](https://github.com/Kaycee276/Chesster/commit/a5e888431ec54daf549512760958329d60311724)), closes [#697](https://github.com/Kaycee276/Chesster/issues/697) [#699](https://github.com/Kaycee276/Chesster/issues/699) [#705](https://github.com/Kaycee276/Chesster/issues/705) [#706](https://github.com/Kaycee276/Chesster/issues/706) [#697](https://github.com/Kaycee276/Chesster/issues/697) [#699](https://github.com/Kaycee276/Chesster/issues/699) [#705](https://github.com/Kaycee276/Chesster/issues/705) [#706](https://github.com/Kaycee276/Chesster/issues/706)
* **stellar-wave:** round-robin scheduler, figurine notation, creator expiry cancel, stockfish endurance tests ([#771](https://github.com/Kaycee276/Chesster/issues/771)) ([05de2f9](https://github.com/Kaycee276/Chesster/commit/05de2f963e488ecae3e986a55a1999155568dcb9)), closes [#660](https://github.com/Kaycee276/Chesster/issues/660) [#661](https://github.com/Kaycee276/Chesster/issues/661) [#664](https://github.com/Kaycee276/Chesster/issues/664) [#666](https://github.com/Kaycee276/Chesster/issues/666)
* **tournament:** implement FIDE Swiss tiebreak scoring with Buchholz Cut 1 and Sonneborn-Berger ([#789](https://github.com/Kaycee276/Chesster/issues/789)) ([37d729f](https://github.com/Kaycee276/Chesster/commit/37d729f1cbcdcf46b98da568f3ce2e77ec43f585))
* **ui:** add copy PGN and FEN buttons with toast feedback in MoveNavigator ([#772](https://github.com/Kaycee276/Chesster/issues/772)) ([a5c7b32](https://github.com/Kaycee276/Chesster/commit/a5c7b3220cb5aa81c4ff83e8260afeadaaf62822)), closes [#481](https://github.com/Kaycee276/Chesster/issues/481) [#564](https://github.com/Kaycee276/Chesster/issues/564) [#487](https://github.com/Kaycee276/Chesster/issues/487) [#496](https://github.com/Kaycee276/Chesster/issues/496)

# [1.40.0](https://github.com/Kaycee276/Chesster/compare/v1.39.1...v1.40.0) (2026-11-01)


### Bug Fixes

* **backend:** add configurable timerService heartbeat intervals and fix socket test presence emission ([6e6e588](https://github.com/Kaycee276/Chesster/commit/6e6e58827575a200f30f7055dd5a81fe48a7278f))
* **backend:** correct distributed lock concurrency mock and stellar signature buffer conversions ([83026fe](https://github.com/Kaycee276/Chesster/commit/83026fe527a032362b859e9e57dcdc83916ad63c))
* **backend:** fix rate limiter subnet module resolution, counting semantics and ipUtils test fixtures ([c984d13](https://github.com/Kaycee276/Chesster/commit/c984d1343e6aac302ebb5bfd3fdb50d7372ea042))
* **backend:** implement matchmaking stress test interface and replace vitest import with jest globals ([af1ef66](https://github.com/Kaycee276/Chesster/commit/af1ef660067eadf5a0085af05260021b7fddd147))
* **backend:** remove deprecated stellar-sdk and migrate signatureAuth to @stellar/stellar-sdk ([a8a9b1e](https://github.com/Kaycee276/Chesster/commit/a8a9b1e18b865906d9369ac2c4a769db1b07981c))
* **backend:** resolve audit verification compatibility and audit export headers ([96b8fbe](https://github.com/Kaycee276/Chesster/commit/96b8fbe1f0fef3eaa45cbeb156aa105ca2dfdb23))
* **bot:** add prioritized stockfish worker pool for engine invocations ([#573](https://github.com/Kaycee276/Chesster/issues/573)) ([ba5d523](https://github.com/Kaycee276/Chesster/commit/ba5d52307917a993653ffdd90f97baf4b0804e06)), closes [#437](https://github.com/Kaycee276/Chesster/issues/437)
* **contracts:** align error code enum assertions and remove invalid token whitelist check in create_match ([e55fac4](https://github.com/Kaycee276/Chesster/commit/e55fac4636c36c5efbd3ee5cf7384c45db160d77))
* **db,board,clock:** resolve issues 471, 472, 473, 474 ([#479](https://github.com/Kaycee276/Chesster/issues/479)) ([8ef019f](https://github.com/Kaycee276/Chesster/commit/8ef019fc3f032973201863184f17bdf6ecfa7a9a))
* escrow self-match validation ([#620](https://github.com/Kaycee276/Chesster/issues/620)) ([da6e721](https://github.com/Kaycee276/Chesster/commit/da6e7217dd6f757d6479c083ac2d169f7d486400))
* **escrow:** enforce per-token minimum wager on match creation ([#572](https://github.com/Kaycee276/Chesster/issues/572)) ([3af31bc](https://github.com/Kaycee276/Chesster/commit/3af31bc65fbd38d9e072177cfbf65d4dad0fef35)), closes [#460](https://github.com/Kaycee276/Chesster/issues/460)
* **frontend:** ignore stats.html from service worker precaching and increase maximumFileSizeToCacheInBytes ([5f3a1b3](https://github.com/Kaycee276/Chesster/commit/5f3a1b33e7d4253219f4d87fa4be155995ff38ec))
* **frontend:** provide fallback escrow contract address in test setup and dynamic lookup in stellarService ([e3b6a76](https://github.com/Kaycee276/Chesster/commit/e3b6a7612b7b93066b0e8e2e48ca1a084fb7e86f))
* **frontend:** resolve eslint issues, move badge accessibility, and mate evaluation formatting ([cdc2025](https://github.com/Kaycee276/Chesster/commit/cdc2025a63dd42c693a62c2588f7a71b04f7483a))
* **frontend:** resolve test regressions, piece set typing, bundle size budget, and pnpm build config ([a6967e2](https://github.com/Kaycee276/Chesster/commit/a6967e2455f9367b926b47a8f24027da470b1921))
* **leaderboard:** cache top-100 player leaderboard in Redis with scheduled TTL invalidation ([#557](https://github.com/Kaycee276/Chesster/issues/557)) ([#561](https://github.com/Kaycee276/Chesster/issues/561)) ([627f07d](https://github.com/Kaycee276/Chesster/commit/627f07df8989b7d3e5d0e5ec72512c4575a60d5d))
* **ui:** add keyboard shortcut navigation (arrow keys & home/end) to MoveNavigator ([#555](https://github.com/Kaycee276/Chesster/issues/555)) ([#568](https://github.com/Kaycee276/Chesster/issues/568)) ([dd7b93e](https://github.com/Kaycee276/Chesster/commit/dd7b93ed5fba97907c3836ee8480bde707fe0d3e))


### Features

* add chat moderation, Swiss pairings, docs, and audit gates ([#547](https://github.com/Kaycee276/Chesster/issues/547)) ([3142fcf](https://github.com/Kaycee276/Chesster/commit/3142fcfba36b3bd1f3cf8cdbcecf003be9a33838))
* add CodeQL/SARIF scanning, Soroban integration docs, and escrow emergency refund ([#482](https://github.com/Kaycee276/Chesster/issues/482)) ([5274a1e](https://github.com/Kaycee276/Chesster/commit/5274a1e487289fba855b85bd97147cf1f6501a07)), closes [#405](https://github.com/Kaycee276/Chesster/issues/405) [#406](https://github.com/Kaycee276/Chesster/issues/406) [#433](https://github.com/Kaycee276/Chesster/issues/433)
* add custom piece sound packs in ThemeSelector and GameSettings, and configure non-blocking docker scan ([#621](https://github.com/Kaycee276/Chesster/issues/621)) ([687ea0e](https://github.com/Kaycee276/Chesster/commit/687ea0ea841232453adeadc59af02bf09a406980))
* add ECO bot play and escrow safety queries ([#548](https://github.com/Kaycee276/Chesster/issues/548)) ([7cd7b4a](https://github.com/Kaycee276/Chesster/commit/7cd7b4a879e1b1dfd4cd7645365df531b4757bf5))
* add escrow multisig pause, event versioning, draw settlement, and math overflow protections ([#571](https://github.com/Kaycee276/Chesster/issues/571)) ([83d53a0](https://github.com/Kaycee276/Chesster/commit/83d53a007f6915c3eea2033b50e442b9051227f0)), closes [#483](https://github.com/Kaycee276/Chesster/issues/483) [#485](https://github.com/Kaycee276/Chesster/issues/485) [#486](https://github.com/Kaycee276/Chesster/issues/486)
* **backend:** add move time entropy, monotonic clocks, annotated pgn and chat rate limiting ([#589](https://github.com/Kaycee276/Chesster/issues/589)) ([476b8e1](https://github.com/Kaycee276/Chesster/commit/476b8e1e0f35a683e5604198ec8422087b42f087)), closes [#464](https://github.com/Kaycee276/Chesster/issues/464) [#462](https://github.com/Kaycee276/Chesster/issues/462) [#463](https://github.com/Kaycee276/Chesster/issues/463) [#461](https://github.com/Kaycee276/Chesster/issues/461)
* batch implementation of issues [#538](https://github.com/Kaycee276/Chesster/issues/538), [#539](https://github.com/Kaycee276/Chesster/issues/539), [#540](https://github.com/Kaycee276/Chesster/issues/540), and [#541](https://github.com/Kaycee276/Chesster/issues/541) ([#590](https://github.com/Kaycee276/Chesster/issues/590)) ([1c56762](https://github.com/Kaycee276/Chesster/commit/1c567623a799cb2b76e904b2bc8e38ce417be478))
* consolidate socket stability, analytics aggregation, auth rotation, and move confirmation ([#560](https://github.com/Kaycee276/Chesster/issues/560)) ([909eeaa](https://github.com/Kaycee276/Chesster/commit/909eeaa407d5e0d5f4c6dae2204fbb20dd989ad4)), closes [#490](https://github.com/Kaycee276/Chesster/issues/490) [#491](https://github.com/Kaycee276/Chesster/issues/491) [#492](https://github.com/Kaycee276/Chesster/issues/492) [hi#stakes](https://github.com/hi/issues/stakes) [#493](https://github.com/Kaycee276/Chesster/issues/493)
* **contracts,backend:** multi-asset escrow config, TTL coverage, auth rate limiting, PGN import ([#546](https://github.com/Kaycee276/Chesster/issues/546)) ([30deb66](https://github.com/Kaycee276/Chesster/commit/30deb66e50fcef5025f34c4c48536121ea3cddd4)), closes [#29](https://github.com/Kaycee276/Chesster/issues/29)
* escrow controls ([#550](https://github.com/Kaycee276/Chesster/issues/550), [#551](https://github.com/Kaycee276/Chesster/issues/551)), SBMM expansion ([#552](https://github.com/Kaycee276/Chesster/issues/552)), anticheat timing ([#553](https://github.com/Kaycee276/Chesster/issues/553)) ([#617](https://github.com/Kaycee276/Chesster/issues/617)) ([5daf140](https://github.com/Kaycee276/Chesster/commit/5daf140cf28011cac035ab79be9374a08b1ce53a)), closes [#601](https://github.com/Kaycee276/Chesster/issues/601)
* **escrow:** add batch cancellation for stalled tournament matches ([#575](https://github.com/Kaycee276/Chesster/issues/575)) ([61152ef](https://github.com/Kaycee276/Chesster/commit/61152ef6db21c5202a82c48a172c6376c085c3fd)), closes [#460](https://github.com/Kaycee276/Chesster/issues/460) [#458](https://github.com/Kaycee276/Chesster/issues/458)
* **escrow:** add Organizer Tier Registry with tiered protocol fee discounts ([#619](https://github.com/Kaycee276/Chesster/issues/619)) ([6b9791b](https://github.com/Kaycee276/Chesster/commit/6b9791b4a8bd7470f509f2c7876aabbd983e5ac3))
* **escrow:** settle spectator side bets with a pull-based proportional pool ([#576](https://github.com/Kaycee276/Chesster/issues/576)) ([41a9fb0](https://github.com/Kaycee276/Chesster/commit/41a9fb0808616c9bc75b4e9122c4e6efc1546f78)), closes [#460](https://github.com/Kaycee276/Chesster/issues/460) [#459](https://github.com/Kaycee276/Chesster/issues/459)
* **frontend:** address issues 514 through 517 ([#592](https://github.com/Kaycee276/Chesster/issues/592)) ([336dcbb](https://github.com/Kaycee276/Chesster/commit/336dcbbebf015645bce1686b913e6bf8fefc6c53))
* implement batch refunds, player lookup, token decimals, and Swagger docs ([#566](https://github.com/Kaycee276/Chesster/issues/566)) ([f96940b](https://github.com/Kaycee276/Chesster/commit/f96940bc77484d41da3aed84dd0025fc9c55c477))
* implement issues 510 through 513 ([#570](https://github.com/Kaycee276/Chesster/issues/570)) ([0c2815f](https://github.com/Kaycee276/Chesster/commit/0c2815f1d8d8a1e217330b4260dbcb3ea3546cf5))
* **notification:** add broadcastHighWagerAlert for Discord/Telegram webhooks ([#533](https://github.com/Kaycee276/Chesster/issues/533)) ([#588](https://github.com/Kaycee276/Chesster/issues/588)) ([2abe6c8](https://github.com/Kaycee276/Chesster/commit/2abe6c8a0a9a4e0e1a7755bcbe48cf8e56567cd7))
* **puzzle:** add daily tactical puzzle streak tracker with local storage persistence ([#554](https://github.com/Kaycee276/Chesster/issues/554)) ([#569](https://github.com/Kaycee276/Chesster/issues/569)) ([8681b07](https://github.com/Kaycee276/Chesster/commit/8681b0753f89267f765724d9311c077ebe67fcf3))
* resolve Chesster issues 506 through 509 ([#595](https://github.com/Kaycee276/Chesster/issues/595)) ([a158616](https://github.com/Kaycee276/Chesster/commit/a158616b9b2630059cff3f38f59b6e1ca602627a))
* **socket:** add RECONCILE_STATE protocol for adaptive reconnect state sync ([#523](https://github.com/Kaycee276/Chesster/issues/523)) ([83048c4](https://github.com/Kaycee276/Chesster/commit/83048c4a2c3bb8430209fcc9cab3d1c2e8e97a07)), closes [#434](https://github.com/Kaycee276/Chesster/issues/434)


### Reverts

* Revert "fix & test: resolve issues [#542](https://github.com/Kaycee276/Chesster/issues/542), [#543](https://github.com/Kaycee276/Chesster/issues/543), and [#544](https://github.com/Kaycee276/Chesster/issues/544) ([#594](https://github.com/Kaycee276/Chesster/issues/594))" ([#616](https://github.com/Kaycee276/Chesster/issues/616)) ([168accf](https://github.com/Kaycee276/Chesster/commit/168accf3ea6370418a285b1f6efdb46797e0e27f))
* revert PR [#618](https://github.com/Kaycee276/Chesster/issues/618) ("docs(architecture): author system architecture overview and escrow sequence diagrams ([#545](https://github.com/Kaycee276/Chesster/issues/545))") ([f12d21b](https://github.com/Kaycee276/Chesster/commit/f12d21b317f25b155186797a901e30e0376dadfe))

# 1.0.0 (2026-10-16)


### Bug Fixes

* **auth:** bound challenge store with expiry sweep and capacity policy ([#391](https://github.com/Nuelthewave/Chesster/issues/391)) ([81fa366](https://github.com/Nuelthewave/Chesster/commit/81fa3661aa5b697b49bbfcd4c0ebba04b6808806))
* **backend:** keep deletion sessions revoked ([f9af09e](https://github.com/Nuelthewave/Chesster/commit/f9af09e24f847519564d28726f17afd0e0e7f352))
* **backend:** prune archived game partitions ([f70c91d](https://github.com/Nuelthewave/Chesster/commit/f70c91d345c6ce34d4b8dc51c392b601c2b1415f))
* **backend:** validate coordinator secret key gracefully and support env alias fallback keys ([cfa57d3](https://github.com/Nuelthewave/Chesster/commit/cfa57d3d3da3dc160d08b71ef989cfafb87b5214))
* **build:** configure visualizer plugin for bundle stats generation ([5c701f9](https://github.com/Nuelthewave/Chesster/commit/5c701f992a78391cbab32f07b600d012bebd8df6))
* **ci:** refresh backend lockfile ([41de40b](https://github.com/Nuelthewave/Chesster/commit/41de40bb0e96bb7426663aa5d2aa6e18687bc1f5))
* **ci:** restore Node 24 in .nvmrc for native Jest ESM require support ([1c21402](https://github.com/Nuelthewave/Chesster/commit/1c21402107a3ec1cea22a34815ad72f336b84461))
* **contracts:** fix clippy len_zero warning in test.rs ([90c2354](https://github.com/Nuelthewave/Chesster/commit/90c235493bb3786a5957d9e7f5ca273331bf93cd))
* **contracts:** reconcile EscrowError limits and format after upstream merge ([be8785a](https://github.com/Nuelthewave/Chesster/commit/be8785a4b9d07e54dbd518df43c7dfd33c00f699))
* **contracts:** reconcile EscrowError limits and format after upstream merge ([40dc134](https://github.com/Nuelthewave/Chesster/commit/40dc134fcd3e60d1ce1276475d7cf9ca80afc4b6))
* **contracts:** repair escrow test boundaries ([e6119ab](https://github.com/Nuelthewave/Chesster/commit/e6119ab1d5f10ed13c8ecd979f83716197d6feba))
* correct workspace CI dependency paths ([99c6f5f](https://github.com/Nuelthewave/Chesster/commit/99c6f5f627b10b4a747c098feb0526025926fb88))
* **database:** add existence checks for optional tables in RLS migration ([#137](https://github.com/Nuelthewave/Chesster/issues/137)) ([8ee29b5](https://github.com/Nuelthewave/Chesster/commit/8ee29b51e552152efa0f2a668cef684e1091a85a))
* **database:** add indexes for game and move queries ([6b76cea](https://github.com/Nuelthewave/Chesster/commit/6b76ceaeb46b1e0fa9e8ec62a7fe9cc0e5656898))
* **database:** drop end_reason from seed (column not in canonical schema) ([c39d4c2](https://github.com/Nuelthewave/Chesster/commit/c39d4c2bcabfd6aa74b8454080991fea1c73c625))
* **database:** sync package-lock with pg dependency ([7abc974](https://github.com/Nuelthewave/Chesster/commit/7abc974180e5e938fff854711cb92886a0c0c4fa))
* **escrow:** resolve clippy bool_assert_comparison warning in test.rs ([e3e5227](https://github.com/Nuelthewave/Chesster/commit/e3e5227855f2554072a0ae96737a198dde03de9e))
* **escrow:** resolve clippy warnings and update wasm size budget limit ([8b66ec1](https://github.com/Nuelthewave/Chesster/commit/8b66ec1363eb62eecb8a7a4d3e41d181b5329468))
* fix payout model ([b553e28](https://github.com/Nuelthewave/Chesster/commit/b553e28575e8b6c44d542525b25faa7b8365fa57))
* **frontend:** remove leave game button while waiting for opponent ([601e34a](https://github.com/Nuelthewave/Chesster/commit/601e34a75ec967b66afd4991c0951736647d0c3e))
* **frontend:** repair SpectatorPage and ChessBoard broken by merge conflicts ([b1566c2](https://github.com/Nuelthewave/Chesster/commit/b1566c22ae2d8bd6cd83aff727c175b12fba4916))
* **frontend:** resolve ESLint errors and Vitest config type overload ([ca643d9](https://github.com/Nuelthewave/Chesster/commit/ca643d91414696c57dfe69c20fa72fade005ff18))
* **health:** update database provider name to Neon PostgreSQL and simplify status page design ([c86a588](https://github.com/Nuelthewave/Chesster/commit/c86a5883999ed7070753a6b21caed75b061d7ce2))
* repair corrupted ChessBoard and GameResultModal components ([e20b18d](https://github.com/Nuelthewave/Chesster/commit/e20b18debb1f3c3d929ced4a78454d7a6769e798))
* resolve build and test failures across frontend, backend, and contracts ([aff2196](https://github.com/Nuelthewave/Chesster/commit/aff219652ea062df677cef2b42f580e7e1dff089))
* resolve cross-origin CSRF validation in production and refine game layout ([69bec13](https://github.com/Nuelthewave/Chesster/commit/69bec138161cf66797a4463de73792507ab0866f))
* resolve frontend/backend env validation and DB schema fallback for time control columns ([ff43083](https://github.com/Nuelthewave/Chesster/commit/ff430839de28b409626af12cfb93029a906683c7))
* resolve issue [#225](https://github.com/Nuelthewave/Chesster/issues/225) ([#270](https://github.com/Nuelthewave/Chesster/issues/270)) ([6f36f74](https://github.com/Nuelthewave/Chesster/commit/6f36f74e0e26ace0dd167325cf41dd9c7952cf63))
* resolve issues [#386](https://github.com/Nuelthewave/Chesster/issues/386), [#387](https://github.com/Nuelthewave/Chesster/issues/387), [#388](https://github.com/Nuelthewave/Chesster/issues/388), [#447](https://github.com/Nuelthewave/Chesster/issues/447) (closes [#386](https://github.com/Nuelthewave/Chesster/issues/386), closes [#387](https://github.com/Nuelthewave/Chesster/issues/387), closes [#388](https://github.com/Nuelthewave/Chesster/issues/388), closes [#447](https://github.com/Nuelthewave/Chesster/issues/447)) ([#451](https://github.com/Nuelthewave/Chesster/issues/451)) ([bd754a8](https://github.com/Nuelthewave/Chesster/commit/bd754a8ad581b78b707fe9f254c85750aeca08df))
* resolve smart contract compilation errors, frontend TS build, and test suite configs ([6e83092](https://github.com/Nuelthewave/Chesster/commit/6e83092faa04528fb9bce38f4e65b0364eb3bb23))
* **seo:** add meta description and robots.txt for Lighthouse SEO compliance ([55047cb](https://github.com/Nuelthewave/Chesster/commit/55047cbfdf358e10d46fa19f4bf6fa000628da20))
* stabilize backend CI test environment ([5f306c8](https://github.com/Nuelthewave/Chesster/commit/5f306c8d1a6fda90dca44151feeb664b7c44e3da))
* stabilize backend CI test environment ([42d5860](https://github.com/Nuelthewave/Chesster/commit/42d58602f7bd9842b105bab003568f55867f8909))
* **test:** resolve Node 22 ESM require error, test env variables, and redis handles ([6a6b6a4](https://github.com/Nuelthewave/Chesster/commit/6a6b6a425c59fcdbdc98c9c5aea8590a7b9b35d2))
* **tests:** resolve escrow test duplication and db health service cache reset ([2ab39aa](https://github.com/Nuelthewave/Chesster/commit/2ab39aa7869fb5d270282de8f1e3402ff8f6e18f))
* **ui:** improve mobile responsiveness and remove overlapping banners and floating controls ([c113498](https://github.com/Nuelthewave/Chesster/commit/c11349829ceed5c08838418488be351a4e1a35e1))


### Features

* **#304:** Implement spectator chat slow-mode and room isolation ([11b0a18](https://github.com/Nuelthewave/Chesster/commit/11b0a187f2648405a4f56c29acace2e19c4ec584)), closes [#304](https://github.com/Nuelthewave/Chesster/issues/304)
* **#306:** Interactive Tactical Puzzle Solver with Hint System ([f2b0ddd](https://github.com/Nuelthewave/Chesster/commit/f2b0ddd1e0aba1aafe5f218145f314e3629b5f2a)), closes [#306](https://github.com/Nuelthewave/Chesster/issues/306)
* add configurable regional wager blocking ([eadb5c0](https://github.com/Nuelthewave/Chesster/commit/eadb5c0c7cf97db4ac8d16a9041e3892390f3373))
* add custom sound theme packs (wood, plastic, arcade, retro 8-bit) ([f468bc1](https://github.com/Nuelthewave/Chesster/commit/f468bc18399aee75a2875aac0f8b11d80bf9b2e0)), closes [#307](https://github.com/Nuelthewave/Chesster/issues/307)
* add escrow retries whitelist and events ([c3edf69](https://github.com/Nuelthewave/Chesster/commit/c3edf691b5629ebea7d0020c6767903e2d226260))
* add escrow unresolved-match fallback ([883b464](https://github.com/Nuelthewave/Chesster/commit/883b4648fafd8b4e6551cf680487f9388e8139a2))
* add low-time warning alert with pulsing border and tick sound ([fbd8e76](https://github.com/Nuelthewave/Chesster/commit/fbd8e762945fc70478b6a56550ebe9cc0099e5bc)), closes [#309](https://github.com/Nuelthewave/Chesster/issues/309)
* add share match link QR code to game lobby ([44de0ef](https://github.com/Nuelthewave/Chesster/commit/44de0ef1e1d3bc0e6182e631b4f6185556a31a99))
* add spectator reactions, themes, controls, and csrf ([7dd4527](https://github.com/Nuelthewave/Chesster/commit/7dd4527b58147e74d21a8c680e287bdcc588af22))
* anti-cheat telemetry, helmet CORS/CSP, touch gestures, animation improvements ([f73de28](https://github.com/Nuelthewave/Chesster/commit/f73de28185075b66218c954419a2ac5b0955aca8)), closes [#105](https://github.com/Nuelthewave/Chesster/issues/105) [#106](https://github.com/Nuelthewave/Chesster/issues/106) [#116](https://github.com/Nuelthewave/Chesster/issues/116) [#120](https://github.com/Nuelthewave/Chesster/issues/120)
* **backend,contracts:** match creation rate limiting, api docs, tournament rake, and disqualification slashing (closes [#151](https://github.com/Nuelthewave/Chesster/issues/151), closes [#152](https://github.com/Nuelthewave/Chesster/issues/152), closes [#221](https://github.com/Nuelthewave/Chesster/issues/221), closes [#222](https://github.com/Nuelthewave/Chesster/issues/222)) ([5ee7463](https://github.com/Nuelthewave/Chesster/commit/5ee7463241d94d809d92824276a8c0e3cdaa4e6d))
* **backend:** add account privacy redaction ([31e417f](https://github.com/Nuelthewave/Chesster/commit/31e417f75e98146c90e15896ccfcbd58957aa66a))
* **backend:** add asynchronous event broadcasting ([7bfb067](https://github.com/Nuelthewave/Chesster/commit/7bfb0672a4cbd944d01603eef7a3bd1f965e87f3))
* **backend:** add automated game archival ([360cb3d](https://github.com/Nuelthewave/Chesster/commit/360cb3decb61b49b866e32609ba0f1de0b4ea421))
* **backend:** add daily active player and match volume aggregation service ([#69](https://github.com/Nuelthewave/Chesster/issues/69)) ([8a7de90](https://github.com/Nuelthewave/Chesster/commit/8a7de9056a3d5f7b393ddef6f89afedc8ee81fc8))
* **backend:** add daily chess puzzles ([5bcaf11](https://github.com/Nuelthewave/Chesster/commit/5bcaf1168916b7722c5f9f7061f81b33215dc1fb))
* **backend:** add dynamic elo bucket expansion to matchmaking ([b0267d8](https://github.com/Nuelthewave/Chesster/commit/b0267d89f8c9228bf723cdbf38400b0b9f41519e)), closes [#248](https://github.com/Nuelthewave/Chesster/issues/248)
* **backend:** add global exception handling & Sentry error reporting middleware ([#61](https://github.com/Nuelthewave/Chesster/issues/61)) ([01ac707](https://github.com/Nuelthewave/Chesster/commit/01ac707ebeadc574dfb1d800bbba887aa1f9ddfa))
* **backend:** add IP rate limiting for WebSocket handshakes ([25cd6c8](https://github.com/Nuelthewave/Chesster/commit/25cd6c83383f2fc300031c6ba54722f7fdd7d240)), closes [#244](https://github.com/Nuelthewave/Chesster/issues/244)
* **backend:** add JWT authentication middleware for profile customization ([0029b98](https://github.com/Nuelthewave/Chesster/commit/0029b981153d48bc06f36b8df4f8f4f4a6143687))
* **backend:** add match audit log export API for dispute resolution ([94f62c8](https://github.com/Nuelthewave/Chesster/commit/94f62c81a1ad2aeda84dd0bc36f6018f66b58fed)), closes [#243](https://github.com/Nuelthewave/Chesster/issues/243)
* **backend:** add referral commission tracking ([43347bf](https://github.com/Nuelthewave/Chesster/commit/43347bfbb937561cc603bc80ded2a78fb1813c40))
* **backend:** add Stockfish AI bot opponent endpoint for single player ([7b2fc89](https://github.com/Nuelthewave/Chesster/commit/7b2fc897b3fb5ba1dc09a0b6b4727029f8f72e6e))
* **backend:** Add structured logging, health checks, PGN/FEN support, and Stellar indexer ([c5cfa80](https://github.com/Nuelthewave/Chesster/commit/c5cfa80778f36852e50dc0f9cb5fc4e1948cc0a1))
* **backend:** add webhook exponential backoff and dead-letter queue ([f527e8f](https://github.com/Nuelthewave/Chesster/commit/f527e8f2ebf1dce6ac1acbfd4ad22358d72b12e5)), closes [#246](https://github.com/Nuelthewave/Chesster/issues/246)
* **backend:** cache user profile stats and match history in redis ([8a76331](https://github.com/Nuelthewave/Chesster/commit/8a763312e68ce144d45776589d1ed48deea93dbd)), closes [#247](https://github.com/Nuelthewave/Chesster/issues/247)
* **backend:** configure Prisma ORM with Supabase connection pooling and schema sync ([154e3ee](https://github.com/Nuelthewave/Chesster/commit/154e3eee0f8502b73ab8fc31b2dbdeaeb267dd7b))
* **backend:** dispatch tournament notifications ([61e4e23](https://github.com/Nuelthewave/Chesster/commit/61e4e23d4b2a1c1fea4bab20a3dfc55c27bc7092))
* **backend:** enable websocket per-message deflate ([b6e68db](https://github.com/Nuelthewave/Chesster/commit/b6e68db91eafb251114e6c2300ab256b831cb628))
* **backend:** enforce wager geo compliance ([e6a8567](https://github.com/Nuelthewave/Chesster/commit/e6a8567ee63fb7ec9c5159a740471f35fc2779e7))
* **backend:** export rich PGN game records ([#393](https://github.com/Nuelthewave/Chesster/issues/393)) ([5a6cdb5](https://github.com/Nuelthewave/Chesster/commit/5a6cdb5953cf1bb562f388bda7030785987cf400))
* **backend:** Implement Distributed Lock for Move Submission using Redis Redlock - Closes [#239](https://github.com/Nuelthewave/Chesster/issues/239) ([75d8595](https://github.com/Nuelthewave/Chesster/commit/75d859539ce4da4cb959593a81f0e6ba6269d4cb))
* **backend:** implement Elo rating update calculation service ([#66](https://github.com/Nuelthewave/Chesster/issues/66)) ([01c966f](https://github.com/Nuelthewave/Chesster/commit/01c966fc6553eaf72dbb25705cb0a9fa6ffe28fb))
* **backend:** implement GET /api/leaderboard endpoint and player stats synchronization ([ab62776](https://github.com/Nuelthewave/Chesster/commit/ab62776d63787cc9492be5347b56b8ed85438dda))
* **backend:** Implement Matchmaking Queue with Elo-Based Rating Pairings ([4e784a8](https://github.com/Nuelthewave/Chesster/commit/4e784a8cb0d42c895eb202367e5886780a1b81fd))
* **backend:** Implement move validation cache, cron cleanup, paginated history, and undo protocol ([18c7696](https://github.com/Nuelthewave/Chesster/commit/18c7696965358a3b01e4faf3aa2331b3d19fec7c)), closes [#60](https://github.com/Nuelthewave/Chesster/issues/60) [#59](https://github.com/Nuelthewave/Chesster/issues/59) [#58](https://github.com/Nuelthewave/Chesster/issues/58) [#54](https://github.com/Nuelthewave/Chesster/issues/54) [#60](https://github.com/Nuelthewave/Chesster/issues/60) [#59](https://github.com/Nuelthewave/Chesster/issues/59) [#58](https://github.com/Nuelthewave/Chesster/issues/58) [#54](https://github.com/Nuelthewave/Chesster/issues/54)
* **backend:** Implement Real-Time Socket.io Tournament Lifecycle Events ([8d40f80](https://github.com/Nuelthewave/Chesster/commit/8d40f80de44653664e82450e121732fd548adb73))
* **backend:** Implement Redis Adapter for Socket.io Clustering & Horizontal Scaling - Closes [#238](https://github.com/Nuelthewave/Chesster/issues/238) ([99707a0](https://github.com/Nuelthewave/Chesster/commit/99707a0af4b63ea07e07b6ac9d3246004d464240))
* **backend:** implement threefold repetition and 50-move draw detection ([8f87590](https://github.com/Nuelthewave/Chesster/commit/8f87590b2c8c67956b62949eaf3396ab6d0dbb32)), closes [#242](https://github.com/Nuelthewave/Chesster/issues/242)
* **backend:** implement webhook notification service for match payout confirmations ([918336a](https://github.com/Nuelthewave/Chesster/commit/918336a25ec4a04dd31d937d0fc4469a0b92de61)), closes [#48](https://github.com/Nuelthewave/Chesster/issues/48) [#49](https://github.com/Nuelthewave/Chesster/issues/49) [#50](https://github.com/Nuelthewave/Chesster/issues/50) [#51](https://github.com/Nuelthewave/Chesster/issues/51)
* **backend:** Implement WebSocket Latency Telemetry and Automatic Disconnect Grace Period - Closes [#240](https://github.com/Nuelthewave/Chesster/issues/240) ([9013e8f](https://github.com/Nuelthewave/Chesster/commit/9013e8f7131a3ad29a4d716f80a532998d5d1fcb))
* **backend:** migrate from Supabase to Neon PostgreSQL and Prisma ([dae00f8](https://github.com/Nuelthewave/Chesster/commit/dae00f86f67a29a83cfc89bc19c93f5f393fadd0))
* **backend:** persist anti-cheat analysis ([07b7f25](https://github.com/Nuelthewave/Chesster/commit/07b7f25e0224d8037c4fee10a91a44a1daf3fcf9))
* **backend:** run stockfish bot moves in a worker thread pool ([c8519d4](https://github.com/Nuelthewave/Chesster/commit/c8519d49b09fc0c06d8820a958a4346c33fcec58)), closes [#241](https://github.com/Nuelthewave/Chesster/issues/241)
* **backend:** Socket.io reconnect grace period + per-player clock increments ([6de060d](https://github.com/Nuelthewave/Chesster/commit/6de060d2a516f26b51796569e3c0f9a7239a13ff)), closes [#43](https://github.com/Nuelthewave/Chesster/issues/43) [#45](https://github.com/Nuelthewave/Chesster/issues/45)
* **backend:** stream game replays over server-sent events ([077b6ba](https://github.com/Nuelthewave/Chesster/commit/077b6ba4a199022f5deca22cc59ade19828c2e44)), closes [#245](https://github.com/Nuelthewave/Chesster/issues/245)
* **batch:** resolve assigned issues 397, 398, 399, 400 (closes [#397](https://github.com/Nuelthewave/Chesster/issues/397), [#398](https://github.com/Nuelthewave/Chesster/issues/398), [#399](https://github.com/Nuelthewave/Chesster/issues/399), [#400](https://github.com/Nuelthewave/Chesster/issues/400)) ([#453](https://github.com/Nuelthewave/Chesster/issues/453)) ([4c0c6f8](https://github.com/Nuelthewave/Chesster/commit/4c0c6f8d359295484b3b8f877c8e6f185aff7706))
* board social card image generator (closes [#310](https://github.com/Nuelthewave/Chesster/issues/310)) ([670fc78](https://github.com/Nuelthewave/Chesster/commit/670fc78f7554b60188a5e8c38fb728e8ca20f90e))
* **chess:** add blindfold and fog-of-war variants ([#395](https://github.com/Nuelthewave/Chesster/issues/395)) ([626a824](https://github.com/Nuelthewave/Chesster/commit/626a8241dcacf8758e61981ef754dca555cf5ee5))
* **contracts,backend:** implement escrow features for issues [#287](https://github.com/Nuelthewave/Chesster/issues/287), [#288](https://github.com/Nuelthewave/Chesster/issues/288), [#289](https://github.com/Nuelthewave/Chesster/issues/289), and [#290](https://github.com/Nuelthewave/Chesster/issues/290) ([4e35ce1](https://github.com/Nuelthewave/Chesster/commit/4e35ce17a5416b47c3be1f8233a0bd080a8a05ff))
* **contracts,ci:** bound stale match GC batches and pin GitHub Actions to commit SHAs (closes [#379](https://github.com/Nuelthewave/Chesster/issues/379), closes [#380](https://github.com/Nuelthewave/Chesster/issues/380)) ([2293056](https://github.com/Nuelthewave/Chesster/commit/229305637594b42dd4ef394ef5abca1b0bf4aead))
* **contracts:** Add comprehensive escrow enhancements ([6f6c89f](https://github.com/Nuelthewave/Chesster/commit/6f6c89f0830d81d4240fd52ff70fabc72923a48d)), closes [#33](https://github.com/Nuelthewave/Chesster/issues/33) [#32](https://github.com/Nuelthewave/Chesster/issues/32) [#31](https://github.com/Nuelthewave/Chesster/issues/31) [#30](https://github.com/Nuelthewave/Chesster/issues/30)
* **contracts:** Add Comprehensive Rustdoc Comments, Stale Match GC, and Native XLM Utilities ([2f2fd6c](https://github.com/Nuelthewave/Chesster/commit/2f2fd6c5a38008459eebadf428d650e6f112dc51))
* **contracts:** Add Cryptographic Ed25519 Result Signature Verification in Escrow Settlement ([98a7a03](https://github.com/Nuelthewave/Chesster/commit/98a7a030e50701788eae50c82b12cd8cfbbe5b02)), closes [#233](https://github.com/Nuelthewave/Chesster/issues/233)
* **contracts:** add emergency pause circuit breaker (issue [#22](https://github.com/Nuelthewave/Chesster/issues/22)) ([910a11f](https://github.com/Nuelthewave/Chesster/commit/910a11ff5ce0c9423ab607eb6bcc321ec5e1bbb4))
* **contracts:** add escrow emergency drain safe-harbor with timelock delay ([f700309](https://github.com/Nuelthewave/Chesster/commit/f700309c5adb0f98b98fa66cd403db440aefabd4))
* **contracts:** Add match cancellation and cooperative mutual draw resolution ([#20](https://github.com/Nuelthewave/Chesster/issues/20)) ([b9118cb](https://github.com/Nuelthewave/Chesster/commit/b9118cba9c68ecf89ee48f5b9ab8c00d278ea1fe))
* **contracts:** add multi-sig emergency admin recovery scheme ([e9264aa](https://github.com/Nuelthewave/Chesster/commit/e9264aa48e9859da9125ad2921a37249cd73c908))
* **contracts:** Add On-Chain Event Emitting for Player Win Streak & Trophy Milestones - Closes [#237](https://github.com/Nuelthewave/Chesster/issues/237) ([fbdb3ea](https://github.com/Nuelthewave/Chesster/commit/fbdb3ea99636c8465445af07ee9c7af85b202185))
* **contracts:** add storage TTL auto-extension, allowance checks, dispute time-lock, and batch resolution ([807a876](https://github.com/Nuelthewave/Chesster/commit/807a8769a1bca8a5e4b6d642afe41eb2843d13b9))
* **contracts:** Escrow security hardening — coordinator rotation, reentrancy guard, balance invariants, upgradeability ([03f1eab](https://github.com/Nuelthewave/Chesster/commit/03f1eab8985b7f68dc0761fe447cef05377e4e3b)), closes [#100](https://github.com/Nuelthewave/Chesster/issues/100) [#103](https://github.com/Nuelthewave/Chesster/issues/103) [#104](https://github.com/Nuelthewave/Chesster/issues/104) [#102](https://github.com/Nuelthewave/Chesster/issues/102) [#100](https://github.com/Nuelthewave/Chesster/issues/100) [#102](https://github.com/Nuelthewave/Chesster/issues/102) [#103](https://github.com/Nuelthewave/Chesster/issues/103) [#104](https://github.com/Nuelthewave/Chesster/issues/104)
* **contracts:** Implement Batch Settlement Function for Concurrent Escrows ([516f067](https://github.com/Nuelthewave/Chesster/commit/516f067e61e0ea003772db1a20078e319a528429)), closes [#236](https://github.com/Nuelthewave/Chesster/issues/236)
* **contracts:** Implement Compact Binary Serialization for Match Storage to Reduce Soroban Gas ([3738574](https://github.com/Nuelthewave/Chesster/commit/3738574ca31c0fa8199728ee205dcb82d41b0f01)), closes [#234](https://github.com/Nuelthewave/Chesster/issues/234)
* **contracts:** implement dynamic platform fee discount for staked token holders ([efda452](https://github.com/Nuelthewave/Chesster/commit/efda452d67933e78d6058b61b36a90b529d4ef22))
* **contracts:** Implement Dynamic Wager Scaling with Configurable Minimum & Maximum Limits ([c5d44b6](https://github.com/Nuelthewave/Chesster/commit/c5d44b6e7275a0d97a7b295ad10d96d95ac334af)), closes [#23](https://github.com/Nuelthewave/Chesster/issues/23)
* **contracts:** implement match expiration & auto-claim refund timeout logic ([e391bc5](https://github.com/Nuelthewave/Chesster/commit/e391bc55195d745db3da1c5521eb60bb6f0fcaba)), closes [#19](https://github.com/Nuelthewave/Chesster/issues/19) [#21](https://github.com/Nuelthewave/Chesster/issues/21)
* **contracts:** implement match nonce, side betting pool, fee discount, and mutual cancellation ([d1b1e5a](https://github.com/Nuelthewave/Chesster/commit/d1b1e5a2d4aa2a513a4774aa6456c0312e28337b)), closes [#34](https://github.com/Nuelthewave/Chesster/issues/34) [#35](https://github.com/Nuelthewave/Chesster/issues/35) [#36](https://github.com/Nuelthewave/Chesster/issues/36) [#37](https://github.com/Nuelthewave/Chesster/issues/37)
* **contracts:** implement nonce-based replay protection for player deposit signatures ([90c3515](https://github.com/Nuelthewave/Chesster/commit/90c35156945a72108c3da08a139315ff95d79624))
* **contracts:** Implement On-Chain Player Elo Rating Ledger Proof ([93d6acb](https://github.com/Nuelthewave/Chesster/commit/93d6acba0b0e3224d05afa6f3c5c053553b1e383))
* **contracts:** Implement platform fee tiering and treasury vault configuration ([#19](https://github.com/Nuelthewave/Chesster/issues/19)) ([b9db53c](https://github.com/Nuelthewave/Chesster/commit/b9db53c606d4dc53d0f9e360c5b0179397b66ad7))
* **contracts:** implement player elo rating commitment and proof-of-skill on stellar ([2491c28](https://github.com/Nuelthewave/Chesster/commit/2491c28a8bcf9824be5300e74096389f877e4e71))
* **contracts:** Implement Time-Based Escrow Forfeit Protocol for Inactive Players ([5b1d670](https://github.com/Nuelthewave/Chesster/commit/5b1d67027dbd7a1960cdc81ceea6029a2fea5dd5)), closes [#231](https://github.com/Nuelthewave/Chesster/issues/231)
* **contracts:** Support Multi-Token Wagers in Soroban Escrow ([0b46b92](https://github.com/Nuelthewave/Chesster/commit/0b46b924fb273783ffa2265b5e348800e7526ec7))
* **contracts:** Support Soroban SAC Token Allowances for Multi-Asset Wagers (USDC / EURC) ([4b75a87](https://github.com/Nuelthewave/Chesster/commit/4b75a878298ffa381f3e9e5aa18e3818bcbb067f)), closes [#232](https://github.com/Nuelthewave/Chesster/issues/232)
* coordinate lobby expiry with Soroban escrow refund ([#396](https://github.com/Nuelthewave/Chesster/issues/396)) ([5a7a6c1](https://github.com/Nuelthewave/Chesster/commit/5a7a6c1eca39348cbd70803cf4f94e3891afa93c)), closes [#lobby-escrow-expiry](https://github.com/Nuelthewave/Chesster/issues/lobby-escrow-expiry)
* **database:** add automated encrypted PostgreSQL backup & snapshot script ([3d93bf3](https://github.com/Nuelthewave/Chesster/commit/3d93bf317bfbd291fb72ac7035f1256b0b3445f9)), closes [#119](https://github.com/Nuelthewave/Chesster/issues/119)
* **database:** add idempotent seed data script for local dev & E2E ([8d7dab4](https://github.com/Nuelthewave/Chesster/commit/8d7dab463dd2cc8c3a0b13d0e8f42dd4559b5973)), closes [#117](https://github.com/Nuelthewave/Chesster/issues/117)
* **database:** add migration runner script with rollback support ([69dc8fa](https://github.com/Nuelthewave/Chesster/commit/69dc8fa81716ab9db9174afab3fcf3458be6f719)), closes [#80](https://github.com/Nuelthewave/Chesster/issues/80)
* **database:** add move history JSONB schema validation constraint ([#77](https://github.com/Nuelthewave/Chesster/issues/77)) ([bb252f6](https://github.com/Nuelthewave/Chesster/commit/bb252f6d1a46b1b2b5e9bfe8c786f4e26dcbfc73))
* **database:** add player match statistics aggregation trigger ([#76](https://github.com/Nuelthewave/Chesster/issues/76)) ([6a745d8](https://github.com/Nuelthewave/Chesster/commit/6a745d854caa09be8f5d9529ce26193645d4b222))
* **database:** add soft delete and archival partitioning migration ([#74](https://github.com/Nuelthewave/Chesster/issues/74)) ([2737e83](https://github.com/Nuelthewave/Chesster/commit/2737e8351c43851bca1b2a1e47cb4d955c3d96d7))
* **database:** add token wager transaction ledger table migration ([#79](https://github.com/Nuelthewave/Chesster/issues/79)) ([d2e0c74](https://github.com/Nuelthewave/Chesster/commit/d2e0c74972c0c1a45fde3947ac412f42aff503a5))
* **database:** add tournament bracket and participant tables migration ([c902d26](https://github.com/Nuelthewave/Chesster/commit/c902d2646daed783abd8d19d3efc736f11f20e78))
* **database:** implement match_audit_logs table for dispute resolution ([96cfa54](https://github.com/Nuelthewave/Chesster/commit/96cfa54816795c760fd665d0f71ef660cd9684ea)), closes [#73](https://github.com/Nuelthewave/Chesster/issues/73)
* **database:** implement puzzles schema, seed script, and atomic escrow settle procedure (closes [#321](https://github.com/Nuelthewave/Chesster/issues/321), closes [#322](https://github.com/Nuelthewave/Chesster/issues/322)) ([c758713](https://github.com/Nuelthewave/Chesster/commit/c758713dec9cea5824382c23b30e12553e7a5c7a))
* **database:** implement Row-Level Security (RLS) policies for all Supabase tables ([#137](https://github.com/Nuelthewave/Chesster/issues/137)) ([e860208](https://github.com/Nuelthewave/Chesster/commit/e86020865e2ed8f493d03d71f67903745946b475))
* **database:** partition games table by month on created_at (012) ([cc63e5a](https://github.com/Nuelthewave/Chesster/commit/cc63e5ae83135d5a41b35b2098ba4033af287903)), closes [#118](https://github.com/Nuelthewave/Chesster/issues/118)
* **db:** [#319](https://github.com/Nuelthewave/Chesster/issues/319) player_rating_history table, [#320](https://github.com/Nuelthewave/Chesster/issues/320) referral_program and claimable_commission_ledger tables ([db5d00c](https://github.com/Nuelthewave/Chesster/commit/db5d00c41ccb4f0ccded0b0e372d0fc37112c344))
* **frontend:** add client-side stockfish evaluation bar ([5eaaca7](https://github.com/Nuelthewave/Chesster/commit/5eaaca7b167d9682b87005d562fa9f06241009fc)), closes [#250](https://github.com/Nuelthewave/Chesster/issues/250)
* **frontend:** add customizable board themes (Wood, Neon, Classic, Marble) ([bca8b13](https://github.com/Nuelthewave/Chesster/commit/bca8b1303e1a7ada5152d3016f159fdfaa7fc28b)), closes [#82](https://github.com/Nuelthewave/Chesster/issues/82)
* **frontend:** add customizable piece sets and board flip toggle ([#125](https://github.com/Nuelthewave/Chesster/issues/125), [#128](https://github.com/Nuelthewave/Chesster/issues/128)) ([7eb1c0f](https://github.com/Nuelthewave/Chesster/commit/7eb1c0f597dc163e2a79a90a50fc5e98bc4b2c4a))
* **frontend:** add in-app notification toast system for game invitations ([#126](https://github.com/Nuelthewave/Chesster/issues/126)) ([bb9b515](https://github.com/Nuelthewave/Chesster/commit/bb9b515ddc72cdf1b916b619e3de39ede5d3a765))
* **frontend:** add keyboard move input, leaderboard filters, disconnect banner, and PGN drag-and-drop ([197b889](https://github.com/Nuelthewave/Chesster/commit/197b8891bbf3e7293d31526c8b0e60786278337b)), closes [#315](https://github.com/Nuelthewave/Chesster/issues/315) [#316](https://github.com/Nuelthewave/Chesster/issues/316) [#317](https://github.com/Nuelthewave/Chesster/issues/317) [#318](https://github.com/Nuelthewave/Chesster/issues/318)
* **frontend:** add live game spectator mode with evaluation bar ([#127](https://github.com/Nuelthewave/Chesster/issues/127)) ([3016823](https://github.com/Nuelthewave/Chesster/commit/30168231d922694287def19f624fc660a554ed79))
* **frontend:** add live system status and endpoint telemetry page at /status ([5c6be4e](https://github.com/Nuelthewave/Chesster/commit/5c6be4e28e6910cb68307127deb19f8f1ef60788))
* **frontend:** add low-time cue, autoplay unlock, and sound service tests ([7bfeda1](https://github.com/Nuelthewave/Chesster/commit/7bfeda1f0fbd0c56183e6323d62972f793fe4996))
* **frontend:** add network/offline connection alert banner ([86ea021](https://github.com/Nuelthewave/Chesster/commit/86ea021c0077610379ee5a1666be91bffc59f52c)), closes [#256](https://github.com/Nuelthewave/Chesster/issues/256)
* **frontend:** add PGN import and visual move replay analyzer ([9335a83](https://github.com/Nuelthewave/Chesster/commit/9335a8358869e051ee92d8416de0e0323ddf1788))
* **frontend:** add player profile page with rating history chart ([629285c](https://github.com/Nuelthewave/Chesster/commit/629285c90b70c992386ab306872d91566ef3cfab)), closes [#255](https://github.com/Nuelthewave/Chesster/issues/255)
* **frontend:** add post-game result modal with PGN copy, rematch and share ([47dfa08](https://github.com/Nuelthewave/Chesster/commit/47dfa0862f640d1e747de2e4835d49e3918a38ae)), closes [#254](https://github.com/Nuelthewave/Chesster/issues/254)
* **frontend:** add right-click arrows and square highlights to the board ([23482a5](https://github.com/Nuelthewave/Chesster/commit/23482a524797106a324bb80caca97d7ba830b6bc))
* **frontend:** add streamer mode with hidden balances ([26215f0](https://github.com/Nuelthewave/Chesster/commit/26215f0621178fb723988c9637997f057751fbbb))
* **frontend:** add touch drag-and-drop piece movement with haptic feedback ([fb8db99](https://github.com/Nuelthewave/Chesster/commit/fb8db997b82c67bb21562aa4627a487ac7d64896))
* **frontend:** build live streamer mode with hidden wager balances, address masking, enlarged board coordinates, and stream overlay route ([8d7ef6c](https://github.com/Nuelthewave/Chesster/commit/8d7ef6cfbc834c4fa66919386ed071f479d87543))
* **frontend:** build Tournament Hub screen with category filters and search ([#228](https://github.com/Nuelthewave/Chesster/issues/228)) ([b83b330](https://github.com/Nuelthewave/Chesster/commit/b83b330e8f32ce483b490864c0b16ab67154c1f0))
* **frontend:** Build Tournament Match Ready Queue Modal and Auto-Redirect Flow ([#273](https://github.com/Nuelthewave/Chesster/issues/273)) ([3ee2cc1](https://github.com/Nuelthewave/Chesster/commit/3ee2cc10fc9db17db960924df60574094d838bfa)), closes [#230](https://github.com/Nuelthewave/Chesster/issues/230)
* **frontend:** Create Interactive Tree Tournament Bracket Component with Live Match Links ([cf9308b](https://github.com/Nuelthewave/Chesster/commit/cf9308bb893cb5cfaf28f5eb67fa33f2777d7f9a)), closes [#229](https://github.com/Nuelthewave/Chesster/issues/229)
* **frontend:** game playback rewind, material display, move indicators, fullscreen ([37f1312](https://github.com/Nuelthewave/Chesster/commit/37f13121e26348fabc120b1ec54a14e6cfb817e8)), closes [#124](https://github.com/Nuelthewave/Chesster/issues/124) [#123](https://github.com/Nuelthewave/Chesster/issues/123) [#112](https://github.com/Nuelthewave/Chesster/issues/112) [#109](https://github.com/Nuelthewave/Chesster/issues/109)
* **frontend:** high-contrast accessibility board theme for low-vision players ([fde1e8f](https://github.com/Nuelthewave/Chesster/commit/fde1e8f2ecb237328725c0fdf37521489cb9578b)), closes [hi#contrast](https://github.com/hi/issues/contrast) [#314](https://github.com/Nuelthewave/Chesster/issues/314) [Hi#Contrast](https://github.com/Hi/issues/Contrast) [hi#contrast](https://github.com/hi/issues/contrast)
* **frontend:** Implement Multi-Language Internationalization (i18n) Framework (EN, ES, FR, ZH) ([cddc5c0](https://github.com/Nuelthewave/Chesster/commit/cddc5c0daa9b42c669016560587bc8f45cfe4549))
* **frontend:** keyboard shortcuts, board accessibility, wager pills, and leaderboard ([d1a3e17](https://github.com/Nuelthewave/Chesster/commit/d1a3e174fa3bd09cc40fa466f1a1a8dbfce96707))
* **frontend:** move accuracy & blunder classification in post-game analysis ([2202e89](https://github.com/Nuelthewave/Chesster/commit/2202e8973a4473962e577fec4bb62072d01b3eb8)), closes [#313](https://github.com/Nuelthewave/Chesster/issues/313)
* **frontend:** resolve analysis depth gauge, touch haptics, i18n, and bracket pan-zoom (closes [#438](https://github.com/Nuelthewave/Chesster/issues/438), closes [#439](https://github.com/Nuelthewave/Chesster/issues/439), closes [#440](https://github.com/Nuelthewave/Chesster/issues/440), closes [#441](https://github.com/Nuelthewave/Chesster/issues/441)) ([#452](https://github.com/Nuelthewave/Chesster/issues/452)) ([8513b01](https://github.com/Nuelthewave/Chesster/commit/8513b01c1e36a693ecda99378ad924c24474de30))
* **frontend:** volume control, PGN/FEN export, multi-wallet, ESLint fixes ([bf7d586](https://github.com/Nuelthewave/Chesster/commit/bf7d5869cd08e672b2b759892f63027cc39ec005)), closes [#107](https://github.com/Nuelthewave/Chesster/issues/107) [#108](https://github.com/Nuelthewave/Chesster/issues/108) [#110](https://github.com/Nuelthewave/Chesster/issues/110) [#111](https://github.com/Nuelthewave/Chesster/issues/111)
* harden chat and add tournament health coverage ([86b8634](https://github.com/Nuelthewave/Chesster/commit/86b86341165a8f15b1bf09767ee1544daadf0abb))
* implement Blindfold Mode & Peek feature (Issue [#305](https://github.com/Nuelthewave/Chesster/issues/305)) ([ca248ad](https://github.com/Nuelthewave/Chesster/commit/ca248ad440ffe045ff2aa33416bc1d909a44b24a))
* implement contract storage TTL, allowance check, batch resolution, and theme mode ([79afb68](https://github.com/Nuelthewave/Chesster/commit/79afb68966be423461f4ddf5848001784cc2c2d5)), closes [#29](https://github.com/Nuelthewave/Chesster/issues/29) [#27](https://github.com/Nuelthewave/Chesster/issues/27) [#25](https://github.com/Nuelthewave/Chesster/issues/25) [#129](https://github.com/Nuelthewave/Chesster/issues/129)
* implement player referral dashboard (closes [#308](https://github.com/Nuelthewave/Chesster/issues/308)) ([cd0eaec](https://github.com/Nuelthewave/Chesster/commit/cd0eaecafed002d9891eab799e9079d6f34a3fc3))
* implement Socket.io reconnect handshake recovery with game state rehydration (issue [#303](https://github.com/Nuelthewave/Chesster/issues/303)) ([b47e1ca](https://github.com/Nuelthewave/Chesster/commit/b47e1cadb2caf75bb3b6c1d174930dc045807409))
* **metrics:** expose websocket telemetry for issue 294 ([#392](https://github.com/Nuelthewave/Chesster/issues/392)) ([4cc634e](https://github.com/Nuelthewave/Chesster/commit/4cc634e6098f1712626c04e7d5aec3dedd796fcd))
* moderate player chat messages ([02bc34a](https://github.com/Nuelthewave/Chesster/commit/02bc34a2b9d15a52a338af62204f47f1acd575bc))
* **platform:** implement openapi specs, release automation, disconnect grace tests, and e2e lobby flow ([#455](https://github.com/Nuelthewave/Chesster/issues/455)) ([5c5d40e](https://github.com/Nuelthewave/Chesster/commit/5c5d40e486d65dfa29cd80f33c9da495378e2503)), closes [#450](https://github.com/Nuelthewave/Chesster/issues/450) [#449](https://github.com/Nuelthewave/Chesster/issues/449) [#448](https://github.com/Nuelthewave/Chesster/issues/448) [#446](https://github.com/Nuelthewave/Chesster/issues/446)
* **rating:** add Glicko-2 player updates ([#394](https://github.com/Nuelthewave/Chesster/issues/394)) ([9d48da0](https://github.com/Nuelthewave/Chesster/commit/9d48da0d50e13a1517b6642ccb73affd0e3f62ba))
* **security,db:** resolve issues [#442](https://github.com/Nuelthewave/Chesster/issues/442), [#443](https://github.com/Nuelthewave/Chesster/issues/443), [#444](https://github.com/Nuelthewave/Chesster/issues/444), [#445](https://github.com/Nuelthewave/Chesster/issues/445) (closes [#442](https://github.com/Nuelthewave/Chesster/issues/442), closes [#443](https://github.com/Nuelthewave/Chesster/issues/443), closes [#444](https://github.com/Nuelthewave/Chesster/issues/444), closes [#445](https://github.com/Nuelthewave/Chesster/issues/445)) ([#454](https://github.com/Nuelthewave/Chesster/issues/454)) ([167f37f](https://github.com/Nuelthewave/Chesster/commit/167f37fd344cab9fbfd94a947ee1a7e8e458e16c))
* **security,testing:** sanitize chat XSS, rate-limit and sanitize API inputs, add frontend unit tests ([3557f66](https://github.com/Nuelthewave/Chesster/commit/3557f66d096cec22f2bc14fffd31a532d56e0698))
* **security:** resolve multiple assigned security tasks (closes [#323](https://github.com/Nuelthewave/Chesster/issues/323), closes [#324](https://github.com/Nuelthewave/Chesster/issues/324), closes [#325](https://github.com/Nuelthewave/Chesster/issues/325), closes [#326](https://github.com/Nuelthewave/Chesster/issues/326)) ([d05e842](https://github.com/Nuelthewave/Chesster/commit/d05e842c69213d89f331af4530f885186fa304ce))
* show wallet XLM/SAC balances in the navbar ([67e389a](https://github.com/Nuelthewave/Chesster/commit/67e389a2af87078b94e544016b8e5ce27b65df9f))
* **tournament:** implement on-chain prize escrow, refund window, bracket seeding, and round advancement ([709f2fc](https://github.com/Nuelthewave/Chesster/commit/709f2fcdf4a15c7f7a845e3b5e6b2dc8a8b9339d)), closes [#219](https://github.com/Nuelthewave/Chesster/issues/219) [#220](https://github.com/Nuelthewave/Chesster/issues/220) [#223](https://github.com/Nuelthewave/Chesster/issues/223) [#224](https://github.com/Nuelthewave/Chesster/issues/224)


### Performance Improvements

* **contracts:** optimize contract WASM size within 64 KB budget limit ([8e14730](https://github.com/Nuelthewave/Chesster/commit/8e1473031ecd98a292ee3558fb3ab2ba12daa4d2))

# [1.39.0](https://github.com/Kaycee276/Chesster/compare/v1.38.4...v1.39.0) (2026-10-15)


### Bug Fixes

* resolve issues [#386](https://github.com/Kaycee276/Chesster/issues/386), [#387](https://github.com/Kaycee276/Chesster/issues/387), [#388](https://github.com/Kaycee276/Chesster/issues/388), [#447](https://github.com/Kaycee276/Chesster/issues/447) (closes [#386](https://github.com/Kaycee276/Chesster/issues/386), closes [#387](https://github.com/Kaycee276/Chesster/issues/387), closes [#388](https://github.com/Kaycee276/Chesster/issues/388), closes [#447](https://github.com/Kaycee276/Chesster/issues/447)) ([#451](https://github.com/Kaycee276/Chesster/issues/451)) ([bd754a8](https://github.com/Kaycee276/Chesster/commit/bd754a8ad581b78b707fe9f254c85750aeca08df))
* **tests:** resolve escrow test duplication and db health service cache reset ([2ab39aa](https://github.com/Kaycee276/Chesster/commit/2ab39aa7869fb5d270282de8f1e3402ff8f6e18f))


### Features

* **batch:** resolve assigned issues 397, 398, 399, 400 (closes [#397](https://github.com/Kaycee276/Chesster/issues/397), [#398](https://github.com/Kaycee276/Chesster/issues/398), [#399](https://github.com/Kaycee276/Chesster/issues/399), [#400](https://github.com/Kaycee276/Chesster/issues/400)) ([#453](https://github.com/Kaycee276/Chesster/issues/453)) ([4c0c6f8](https://github.com/Kaycee276/Chesster/commit/4c0c6f8d359295484b3b8f877c8e6f185aff7706))
* **frontend:** resolve analysis depth gauge, touch haptics, i18n, and bracket pan-zoom (closes [#438](https://github.com/Kaycee276/Chesster/issues/438), closes [#439](https://github.com/Kaycee276/Chesster/issues/439), closes [#440](https://github.com/Kaycee276/Chesster/issues/440), closes [#441](https://github.com/Kaycee276/Chesster/issues/441)) ([#452](https://github.com/Kaycee276/Chesster/issues/452)) ([8513b01](https://github.com/Kaycee276/Chesster/commit/8513b01c1e36a693ecda99378ad924c24474de30))
* **platform:** implement openapi specs, release automation, disconnect grace tests, and e2e lobby flow ([#455](https://github.com/Kaycee276/Chesster/issues/455)) ([5c5d40e](https://github.com/Kaycee276/Chesster/commit/5c5d40e486d65dfa29cd80f33c9da495378e2503)), closes [#450](https://github.com/Kaycee276/Chesster/issues/450) [#449](https://github.com/Kaycee276/Chesster/issues/449) [#448](https://github.com/Kaycee276/Chesster/issues/448) [#446](https://github.com/Kaycee276/Chesster/issues/446)
* **security,db:** resolve issues [#442](https://github.com/Kaycee276/Chesster/issues/442), [#443](https://github.com/Kaycee276/Chesster/issues/443), [#444](https://github.com/Kaycee276/Chesster/issues/444), [#445](https://github.com/Kaycee276/Chesster/issues/445) (closes [#442](https://github.com/Kaycee276/Chesster/issues/442), closes [#443](https://github.com/Kaycee276/Chesster/issues/443), closes [#444](https://github.com/Kaycee276/Chesster/issues/444), closes [#445](https://github.com/Kaycee276/Chesster/issues/445)) ([#454](https://github.com/Kaycee276/Chesster/issues/454)) ([167f37f](https://github.com/Kaycee276/Chesster/commit/167f37fd344cab9fbfd94a947ee1a7e8e458e16c))

## [1.40.0](https://github.com/Kaycee276/Chesster/compare/v1.39.1...v1.40.0) (2026-12-18)


### Features

* 24h volume analytics, tournament payout escrow, monotonic timer test, FEN validation ([#735](https://github.com/Kaycee276/Chesster/issues/735)) ([965cd6a](https://github.com/Kaycee276/Chesster/commit/965cd6a3026668a195632dea72b6645d46539c75)), closes [#639](https://github.com/Kaycee276/Chesster/issues/639)
* add custom piece sound packs in ThemeSelector and GameSettings, and configure non-blocking docker scan ([#621](https://github.com/Kaycee276/Chesster/issues/621)) ([687ea0e](https://github.com/Kaycee276/Chesster/commit/687ea0ea841232453adeadc59af02bf09a406980))
* add offline play, accessible board and safe move archival ([#775](https://github.com/Kaycee276/Chesster/issues/775)) ([6ef605e](https://github.com/Kaycee276/Chesster/commit/6ef605e4ccb579c2ad4b1c92c96552edd6e8dfb3)), closes [#761](https://github.com/Kaycee276/Chesster/issues/761) [#760](https://github.com/Kaycee276/Chesster/issues/760) [#759](https://github.com/Kaycee276/Chesster/issues/759) [#758](https://github.com/Kaycee276/Chesster/issues/758)
* add puzzle ETag caching, websocket stress test, wallet session recovery, and tournament refund pipeline ([#769](https://github.com/Kaycee276/Chesster/issues/769)) ([c7422be](https://github.com/Kaycee276/Chesster/commit/c7422be5c72209092a4461e19d954c0b43f6d8b8)), closes [#740](https://github.com/Kaycee276/Chesster/issues/740) [#716](https://github.com/Kaycee276/Chesster/issues/716) [#714](https://github.com/Kaycee276/Chesster/issues/714) [#712](https://github.com/Kaycee276/Chesster/issues/712)
* add replay backups and adaptive puzzle training ([#717](https://github.com/Kaycee276/Chesster/issues/717)) ([ef6b26d](https://github.com/Kaycee276/Chesster/commit/ef6b26dad0de3d36a1adf444546b8e09cfd60830))
* add spectator delay and chess personalization ([#774](https://github.com/Kaycee276/Chesster/issues/774)) ([6716fca](https://github.com/Kaycee276/Chesster/commit/6716fca1b63100a492b5dbcf6ead36aa1e608b79)), closes [#756](https://github.com/Kaycee276/Chesster/issues/756) [#754](https://github.com/Kaycee276/Chesster/issues/754) [#752](https://github.com/Kaycee276/Chesster/issues/752) [#751](https://github.com/Kaycee276/Chesster/issues/751)
* **analysis:** add board editor for custom positions ([#757](https://github.com/Kaycee276/Chesster/issues/757)) ([#779](https://github.com/Kaycee276/Chesster/issues/779)) ([2176f64](https://github.com/Kaycee276/Chesster/commit/2176f644367c395558e13c3bb3a5829d49df3bf3))
* antiCheat tactical flags, matchmaking streams, escrow idempotency, clock a11y ([#724](https://github.com/Kaycee276/Chesster/issues/724)) ([497c628](https://github.com/Kaycee276/Chesster/commit/497c6282e52c72a2aa0b76b499d5f9e3903bc9cf)), closes [#645](https://github.com/Kaycee276/Chesster/issues/645)
* **chat:** implement profanity filter, char truncation, and duplicate spam limiter ([#801](https://github.com/Kaycee276/Chesster/issues/801)) ([ad39c9c](https://github.com/Kaycee276/Chesster/commit/ad39c9c5a3ab7c02fe8219c6550762e99ff30d66))
* disconnect grace scheduler, webhook HMAC verification, escrow cancel events and wager limit tests ([#686](https://github.com/Kaycee276/Chesster/issues/686)) ([16beb87](https://github.com/Kaycee276/Chesster/commit/16beb87511a8ce44e37504d1ad2cea8c0697678c))
* escrow controls ([#550](https://github.com/Kaycee276/Chesster/issues/550), [#551](https://github.com/Kaycee276/Chesster/issues/551)), SBMM expansion ([#552](https://github.com/Kaycee276/Chesster/issues/552)), anticheat timing ([#553](https://github.com/Kaycee276/Chesster/issues/553)) ([#617](https://github.com/Kaycee276/Chesster/issues/617)) ([5daf140](https://github.com/Kaycee276/Chesster/commit/5daf140cf28011cac035ab79be9374a08b1ce53a))
* **escrow,ci:** add token recovery, fee event, match pagination, and Lighthouse audit ([#768](https://github.com/Kaycee276/Chesster/issues/768)) ([41ec5a9](https://github.com/Kaycee276/Chesster/commit/41ec5a9e315f9413d3f7b23843abfcbe73ffe91b))
* **escrow,security:** automated dlq retry worker and signed audit trail export ([#748](https://github.com/Kaycee276/Chesster/issues/748), [#749](https://github.com/Kaycee276/Chesster/issues/749)) ([#776](https://github.com/Kaycee276/Chesster/issues/776)) ([c9b0c08](https://github.com/Kaycee276/Chesster/commit/c9b0c085a25afd8db64e64a7673121246f33e3db))
* **escrow:** add Organizer Tier Registry with tiered protocol fee discounts ([#619](https://github.com/Kaycee276/Chesster/issues/619)) ([6b9791b](https://github.com/Kaycee276/Chesster/commit/6b9791b4a8bd7470f509f2c7876aabbd983e5ac3))
* **frontend:** add keyboard shortcuts helper to live games ([#750](https://github.com/Kaycee276/Chesster/issues/750)) ([#780](https://github.com/Kaycee276/Chesster/issues/780)) ([4bfca02](https://github.com/Kaycee276/Chesster/commit/4bfca02669379853dd563d9a6125373f4da3ab5c))
* **frontend:** CAPS accuracy score, mobile drawer layout, and eval bar orientation flip (closes [#683](https://github.com/Kaycee276/Chesster/issues/683), [#684](https://github.com/Kaycee276/Chesster/issues/684), [#695](https://github.com/Kaycee276/Chesster/issues/695)) ([#766](https://github.com/Kaycee276/Chesster/issues/766)) ([29e7b16](https://github.com/Kaycee276/Chesster/commit/29e7b161ae2210294383534956b7c4be42fbc919))
* historical match seed generator and interactive engine analysis controls (closes [#795](https://github.com/Kaycee276/Chesster/issues/795), closes [#796](https://github.com/Kaycee276/Chesster/issues/796)) ([#803](https://github.com/Kaycee276/Chesster/issues/803)) ([e81efbe](https://github.com/Kaycee276/Chesster/commit/e81efbe1f22cfab757f1ea53a72254b100b0d46f))
* implement ACPL profiling, Redis metrics, correlation ID middleware, and escrow tiered fee discounts ([#767](https://github.com/Kaycee276/Chesster/issues/767)) ([71546da](https://github.com/Kaycee276/Chesster/commit/71546dae20166de44f805027f51dcf6bc20b178e))
* implement backend and contracts enhancements for chess platform ([#730](https://github.com/Kaycee276/Chesster/issues/730)) ([c70d8ab](https://github.com/Kaycee276/Chesster/commit/c70d8ab02f3f75a818522fd17430bfd68823116c))
* implement backend enhancements for bot, escrow, webhook, and socket services ([#720](https://github.com/Kaycee276/Chesster/issues/720)) ([add3f1a](https://github.com/Kaycee276/Chesster/commit/add3f1a57403746e88586fb7b4e6cefd94ff532d))
* implement stellar wave enhancements for all 4 assigned issues ([#726](https://github.com/Kaycee276/Chesster/issues/726)) ([9bc0bd1](https://github.com/Kaycee276/Chesster/commit/9bc0bd134f2806b4898376f2cfb023c25f1c2cd2))
* implement stellar wave enhancements for all 4 assigned issues ([#727](https://github.com/Kaycee276/Chesster/issues/727)) ([52eb84e](https://github.com/Kaycee276/Chesster/commit/52eb84e2d93efbbfbd35260b5825683d8f26efc4))
* implement stellar wave enhancements for all 4 assigned issues ([#729](https://github.com/Kaycee276/Chesster/issues/729)) ([27d9b12](https://github.com/Kaycee276/Chesster/commit/27d9b12c65dc72660565d2c37328fa5276e86d6d))
* implement stellar wave enhancements for all 4 assigned issues ([#731](https://github.com/Kaycee276/Chesster/issues/731)) ([972f560](https://github.com/Kaycee276/Chesster/commit/972f560c5b38c61833422e221c07ea15ab944573))
* implement stellar wave enhancements for all 4 assigned issues ([#732](https://github.com/Kaycee276/Chesster/issues/732)) ([edee5de](https://github.com/Kaycee276/Chesster/commit/edee5dea6f36fbc1422db920f6d5236c65e43524))
* improve quick chat analysis move retention and PGN validation ([#718](https://github.com/Kaycee276/Chesster/issues/718)) ([e7d62e9](https://github.com/Kaycee276/Chesster/commit/e7d62e98fa7615add9dfed5704ce74ef6b44c147))
* matchmaking stress tests, escrow security model, audit gate, wasm size report ([#734](https://github.com/Kaycee276/Chesster/issues/734)) ([e3301c2](https://github.com/Kaycee276/Chesster/commit/e3301c297f27527b6d023f282b19446b60840483))
* **metrics,ci:** export matchmaking metrics and enforce bundle size budgets (closes [#544](https://github.com/Kaycee276/Chesster/issues/544), [#659](https://github.com/Kaycee276/Chesster/issues/659)) ([#733](https://github.com/Kaycee276/Chesster/issues/733)) ([0087ee5](https://github.com/Kaycee276/Chesster/commit/0087ee5f74639d2ef65ccd9b91bd88dabfcef65a))
* move burst anti-cheat, drag snap preview, toast countdown, ELO percentile ([#723](https://github.com/Kaycee276/Chesster/issues/723)) ([645e468](https://github.com/Kaycee276/Chesster/commit/645e468b83d67cc3ccbb4ceea7ae889dde2d46e2))
* resolve Chesster issues 506 through 509 ([#595](https://github.com/Kaycee276/Chesster/issues/595)) ([a158616](https://github.com/Kaycee276/Chesster/commit/a158616b9b2630059cff3f38f59b6e1ca602627a))
* stellar wave enhancements for four assigned issues ([#770](https://github.com/Kaycee276/Chesster/issues/770)) ([a5e8884](https://github.com/Kaycee276/Chesster/commit/a5e888431ec54daf549512760958329d60311724)), closes [#697](https://github.com/Kaycee276/Chesster/issues/697) [#699](https://github.com/Kaycee276/Chesster/issues/699) [#705](https://github.com/Kaycee276/Chesster/issues/705) [#706](https://github.com/Kaycee276/Chesster/issues/706)
* **stellar-wave:** round-robin scheduler, figurine notation, creator expiry cancel, stockfish endurance tests ([#771](https://github.com/Kaycee276/Chesster/issues/771)) ([05de2f9](https://github.com/Kaycee276/Chesster/commit/05de2f963e488ecae3e986a55a1999155568dcb9)), closes [#660](https://github.com/Kaycee276/Chesster/issues/660) [#661](https://github.com/Kaycee276/Chesster/issues/661) [#664](https://github.com/Kaycee276/Chesster/issues/664) [#666](https://github.com/Kaycee276/Chesster/issues/666)
* **tournament:** implement FIDE Swiss tiebreak scoring with Buchholz Cut 1 and Sonneborn-Berger ([#789](https://github.com/Kaycee276/Chesster/issues/789)) ([37d729f](https://github.com/Kaycee276/Chesster/commit/37d729f1cbcdcf46b98da568f3ce2e77ec43f585))
* **ui:** add copy PGN and FEN buttons with toast feedback in MoveNavigator ([#772](https://github.com/Kaycee276/Chesster/issues/772)) ([a5c7b32](https://github.com/Kaycee276/Chesster/commit/a5c7b3220cb5aa81c4ff83e8260afeadaaf62822))


### Bug Fixes

* **backend:** add configurable timerService heartbeat intervals and fix socket test presence emission ([6e6e588](https://github.com/Kaycee276/Chesster/commit/6e6e58827575a200f30f7055dd5a81fe48a7278f))
* **backend:** correct distributed lock concurrency mock and stellar signature buffer conversions ([83026fe](https://github.com/Kaycee276/Chesster/commit/83026fe527a032362b859e9e57dcdc83916ad63c))
* **backend:** fix rate limiter subnet module resolution, counting semantics and ipUtils test fixtures ([c984d13](https://github.com/Kaycee276/Chesster/commit/c984d1343e6aac302ebb5bfd3fdb50d7372ea042))
* **backend:** implement matchmaking stress test interface and replace vitest import with jest globals ([af1ef66](https://github.com/Kaycee276/Chesster/commit/af1ef660067eadf5a0085af05260021b7fddd147))
* **backend:** remove deprecated stellar-sdk and migrate signatureAuth to @stellar/stellar-sdk ([a8a9b1e](https://github.com/Kaycee276/Chesster/commit/a8a9b1e18b865906d9369ac2c4a769db1b07981c))
* **backend:** resolve audit verification compatibility and audit export headers ([96b8fbe](https://github.com/Kaycee276/Chesster/commit/96b8fbe1f0fef3eaa45cbeb156aa105ca2dfdb23))
* **ci:** rustfmt, patch new advisories, serve Lighthouse via vite preview ([1f92100](https://github.com/Kaycee276/Chesster/commit/1f92100e8c6925d1fd5799f1c3a0b967baf8b370))
* **contracts:** align error code enum assertions and remove invalid token whitelist check in create_match ([e55fac4](https://github.com/Kaycee276/Chesster/commit/e55fac4636c36c5efbd3ee5cf7384c45db160d77))
* **contracts:** clear clippy -D warnings in escrow ([6c8cfb0](https://github.com/Kaycee276/Chesster/commit/6c8cfb08b4c3296c5a1c3dbb412e1231957a8353))
* escrow self-match validation ([#620](https://github.com/Kaycee276/Chesster/issues/620)) ([da6e721](https://github.com/Kaycee276/Chesster/commit/da6e7217dd6f757d6479c083ac2d169f7d486400))
* **frontend:** ignore stats.html from service worker precaching and increase maximumFileSizeToCacheInBytes ([5f3a1b3](https://github.com/Kaycee276/Chesster/commit/5f3a1b33e7d4253219f4d87fa4be155995ff38ec))
* **frontend:** pause toast countdown on keyboard focus ([#777](https://github.com/Kaycee276/Chesster/issues/777)) ([8c46e5e](https://github.com/Kaycee276/Chesster/commit/8c46e5ec877dc5dafb0cfb6b6a19ea630c98cbd3))
* **frontend:** provide fallback escrow contract address in test setup and dynamic lookup in stellarService ([e3b6a76](https://github.com/Kaycee276/Chesster/commit/e3b6a7612b7b93066b0e8e2e48ca1a084fb7e86f))
* **frontend:** resolve eslint issues, move badge accessibility, and mate evaluation formatting ([cdc2025](https://github.com/Kaycee276/Chesster/commit/cdc2025a63dd42c693a62c2588f7a71b04f7483a))
* **frontend:** resolve test regressions, piece set typing, bundle size budget, and pnpm build config ([a6967e2](https://github.com/Kaycee276/Chesster/commit/a6967e2455f9367b926b47a8f24027da470b1921))
* harden bot inputs and tournament coverage with CI gates ([#773](https://github.com/Kaycee276/Chesster/issues/773)) ([94f2462](https://github.com/Kaycee276/Chesster/commit/94f24627de9b61d6273e37d00aff8aacd6fba98e)), closes [#765](https://github.com/Kaycee276/Chesster/issues/765) [#764](https://github.com/Kaycee276/Chesster/issues/764) [#763](https://github.com/Kaycee276/Chesster/issues/763) [#762](https://github.com/Kaycee276/Chesster/issues/762)
* protect wallet login and match connections and delay fee updates ([#719](https://github.com/Kaycee276/Chesster/issues/719)) ([a05fbc6](https://github.com/Kaycee276/Chesster/commit/a05fbc66172549c4775b536d07ee7b5733b6dfc3))
* restore builds and test suites on dev ([a7824fe](https://github.com/Kaycee276/Chesster/commit/a7824fe3d89026ffe186d400894136f1aca0c4ad))
* restore dev builds/tests, secure set_arbiters, merge master ([017a376](https://github.com/Kaycee276/Chesster/commit/017a3760a379be946f005b85e7a9047db8c3f45e))
* **tournament:** clamp bracket zoom and follow the pointer ([#755](https://github.com/Kaycee276/Chesster/issues/755)) ([#778](https://github.com/Kaycee276/Chesster/issues/778)) ([10ead5c](https://github.com/Kaycee276/Chesster/commit/10ead5c730df6a85f7fd221d9aa9d3c8e0cbf68f))


### Documentation

* **architecture:** author system architecture overview and escrow sequence diagrams ([#545](https://github.com/Kaycee276/Chesster/issues/545)) ([#618](https://github.com/Kaycee276/Chesster/issues/618)) ([09a5617](https://github.com/Kaycee276/Chesster/commit/09a5617f49db467ce16623f861920d46d931f630))
* **contributing:** enforce maintainer-created and maintainer-assigned issue policy ([a3a1436](https://github.com/Kaycee276/Chesster/commit/a3a1436ab3dcb56d38f1ac61eb5610de4236c598))


### Tests

* **contracts:** fuzz cancellation stake conservation ([#722](https://github.com/Kaycee276/Chesster/issues/722)) ([684749c](https://github.com/Kaycee276/Chesster/commit/684749cb1cb7e29a43f382e99d90015e934954a6))
* **frontend:** add BroadcastScoreboard component coverage ([#721](https://github.com/Kaycee276/Chesster/issues/721)) ([be97e48](https://github.com/Kaycee276/Chesster/commit/be97e4826a7ee93180eec39bcf3681fc513c4f35))


### Continuous Integration

* allow pnpm builds in frontend and align backend audit failure gate ([272328b](https://github.com/Kaycee276/Chesster/commit/272328bcd230e640562e85c018888e27e7efb51c))
* **audit:** ignore transitive soroban crypto-bigint advisory across workflows and cargo config ([7d14622](https://github.com/Kaycee276/Chesster/commit/7d1462262b59fad0bbae95d06ac2b0f5265beca7))
* configure lighthouserc preview command and ignore transitive soroban crypto-bigint advisory ([1d1b1a9](https://github.com/Kaycee276/Chesster/commit/1d1b1a9d54597e05651f1c245dc76ae3f39c617f))
* **github:** add assignment guard workflow to prevent unauthorized self-assignments ([ff113cb](https://github.com/Kaycee276/Chesster/commit/ff113cb88f45a58aadc50555f1ae36cfbc065790))
* raise wasm budget, ignore dalek advisory, align Node security gate ([ef4e3f9](https://github.com/Kaycee276/Chesster/commit/ef4e3f91827becbd24f4ed66da55857a37ffdae3))
* **release:** push release commit and tag with a deploy key ([e8434cf](https://github.com/Kaycee276/Chesster/commit/e8434cf8a71261451e7561f69244d14098d3ae29))
* **release:** push release commit and tag with a deploy key ([f67f46e](https://github.com/Kaycee276/Chesster/commit/f67f46e8932424ee113324e93f3aac10282ef2f9))
* **security-audit:** run on every push and PR ([3ccd504](https://github.com/Kaycee276/Chesster/commit/3ccd504b2e369f927f080caae1faaff7ae28a9e8))
* **security-audit:** run on every push and PR ([3f0691e](https://github.com/Kaycee276/Chesster/commit/3f0691edc72de16eb4000603e557992d325da1eb))
* **security:** align container vulnerability gate with continue-on-error and updated trivyignores ([26c1dc8](https://github.com/Kaycee276/Chesster/commit/26c1dc881b7b504392c01c44647e60caf2587e27))
* **security:** configure trivyignore and strip global npm from runner image ([941440e](https://github.com/Kaycee276/Chesster/commit/941440e208d5d0dc39aacbad32294e101c7b45a7))

## [1.39.1](https://github.com/Kaycee276/Chesster/compare/v1.39.0...v1.39.1) (2026-10-18)


### Continuous Integration

* **release:** upgrade release-please action and fix workflow permissions ([b09166f](https://github.com/Kaycee276/Chesster/commit/b09166f6760c74987f66426da8409a636d2c59f3))

## [1.39.0](https://github.com/Kaycee276/Chesster/compare/v1.38.4...v1.39.0) (2026-10-16)


### Features

* **batch:** resolve assigned issues 397, 398, 399, 400 (closes [#397](https://github.com/Kaycee276/Chesster/issues/397), [#398](https://github.com/Kaycee276/Chesster/issues/398), [#399](https://github.com/Kaycee276/Chesster/issues/399), [#400](https://github.com/Kaycee276/Chesster/issues/400)) ([#453](https://github.com/Kaycee276/Chesster/issues/453)) ([4c0c6f8](https://github.com/Kaycee276/Chesster/commit/4c0c6f8d359295484b3b8f877c8e6f185aff7706))
* **frontend:** resolve analysis depth gauge, touch haptics, i18n, and bracket pan-zoom (closes [#438](https://github.com/Kaycee276/Chesster/issues/438), closes [#439](https://github.com/Kaycee276/Chesster/issues/439), closes [#440](https://github.com/Kaycee276/Chesster/issues/440), closes [#441](https://github.com/Kaycee276/Chesster/issues/441)) ([#452](https://github.com/Kaycee276/Chesster/issues/452)) ([8513b01](https://github.com/Kaycee276/Chesster/commit/8513b01c1e36a693ecda99378ad924c24474de30))
* **platform:** implement openapi specs, release automation, disconnect grace tests, and e2e lobby flow ([#455](https://github.com/Kaycee276/Chesster/issues/455)) ([5c5d40e](https://github.com/Kaycee276/Chesster/commit/5c5d40e486d65dfa29cd80f33c9da495378e2503))
* **security,db:** resolve issues [#442](https://github.com/Kaycee276/Chesster/issues/442), [#443](https://github.com/Kaycee276/Chesster/issues/443), [#444](https://github.com/Kaycee276/Chesster/issues/444), [#445](https://github.com/Kaycee276/Chesster/issues/445) (closes [#442](https://github.com/Kaycee276/Chesster/issues/442), closes [#443](https://github.com/Kaycee276/Chesster/issues/443), closes [#444](https://github.com/Kaycee276/Chesster/issues/444), closes [#445](https://github.com/Kaycee276/Chesster/issues/445)) ([#454](https://github.com/Kaycee276/Chesster/issues/454)) ([167f37f](https://github.com/Kaycee276/Chesster/commit/167f37fd344cab9fbfd94a947ee1a7e8e458e16c))


### Bug Fixes

* resolve issues [#386](https://github.com/Kaycee276/Chesster/issues/386), [#387](https://github.com/Kaycee276/Chesster/issues/387), [#388](https://github.com/Kaycee276/Chesster/issues/388), [#447](https://github.com/Kaycee276/Chesster/issues/447) (closes [#386](https://github.com/Kaycee276/Chesster/issues/386), closes [#387](https://github.com/Kaycee276/Chesster/issues/387), closes [#388](https://github.com/Kaycee276/Chesster/issues/388), closes [#447](https://github.com/Kaycee276/Chesster/issues/447)) ([#451](https://github.com/Kaycee276/Chesster/issues/451)) ([bd754a8](https://github.com/Kaycee276/Chesster/commit/bd754a8ad581b78b707fe9f254c85750aeca08df))
* **tests:** resolve escrow test duplication and db health service cache reset ([2ab39aa](https://github.com/Kaycee276/Chesster/commit/2ab39aa7869fb5d270282de8f1e3402ff8f6e18f))


### Documentation

* add FLOSSAfrica funding badge and support section ([d864a44](https://github.com/Kaycee276/Chesster/commit/d864a44cae68bc20a74d0a381d11aa9d574a4cb4))
* **governance:** establish dev-branch contribution workflow and updated CI guides ([21f9c68](https://github.com/Kaycee276/Chesster/commit/21f9c68fa006845a7ff6e97ce28528500f02ebbf))


### Continuous Integration

* **release:** release only from master so GitHub releases are marked latest ([0aa3748](https://github.com/Kaycee276/Chesster/commit/0aa37482ebafd04412de4a6047ce3d8209d614d9))
* **release:** upgrade release-please action and fix workflow permissions ([b09166f](https://github.com/Kaycee276/Chesster/commit/b09166f6760c74987f66426da8409a636d2c59f3))

## [1.38.4](https://github.com/Kaycee276/Chesster/compare/v1.38.3...v1.38.4) (2026-10-05)


### Bug Fixes

* **build:** configure visualizer plugin for bundle stats generation ([5c701f9](https://github.com/Kaycee276/Chesster/commit/5c701f992a78391cbab32f07b600d012bebd8df6))

## [1.38.3](https://github.com/Kaycee276/Chesster/compare/v1.38.2...v1.38.3) (2026-10-05)


### Bug Fixes

* **seo:** add meta description and robots.txt for Lighthouse SEO compliance ([55047cb](https://github.com/Kaycee276/Chesster/commit/55047cbfdf358e10d46fa19f4bf6fa000628da20))

## [1.38.2](https://github.com/Kaycee276/Chesster/compare/v1.38.1...v1.38.2) (2026-10-05)


### Bug Fixes

* **ci:** restore Node 24 in .nvmrc for native Jest ESM require support ([1c21402](https://github.com/Kaycee276/Chesster/commit/1c21402107a3ec1cea22a34815ad72f336b84461))

## [1.38.1](https://github.com/Kaycee276/Chesster/compare/v1.38.0...v1.38.1) (2026-10-05)


### Bug Fixes

* **test:** resolve Node 22 ESM require error, test env variables, and redis handles ([6a6b6a4](https://github.com/Kaycee276/Chesster/commit/6a6b6a425c59fcdbdc98c9c5aea8590a7b9b35d2))

# [1.38.0](https://github.com/Kaycee276/Chesster/compare/v1.37.0...v1.38.0) (2026-10-05)


### Bug Fixes

* **health:** update database provider name to Neon PostgreSQL and simplify status page design ([c86a588](https://github.com/Kaycee276/Chesster/commit/c86a5883999ed7070753a6b21caed75b061d7ce2))
* **ui:** improve mobile responsiveness and remove overlapping banners and floating controls ([c113498](https://github.com/Kaycee276/Chesster/commit/c11349829ceed5c08838418488be351a4e1a35e1))


### Features

* **frontend:** add live system status and endpoint telemetry page at /status ([5c6be4e](https://github.com/Kaycee276/Chesster/commit/5c6be4e28e6910cb68307127deb19f8f1ef60788))

# [1.37.0](https://github.com/Kaycee276/Chesster/compare/v1.36.1...v1.37.0) (2026-10-04)


### Features

* **backend:** implement GET /api/leaderboard endpoint and player stats synchronization ([ab62776](https://github.com/Kaycee276/Chesster/commit/ab62776d63787cc9492be5347b56b8ed85438dda))

## [1.36.1](https://github.com/Kaycee276/Chesster/compare/v1.36.0...v1.36.1) (2026-10-04)


### Bug Fixes

* resolve cross-origin CSRF validation in production and refine game layout ([69bec13](https://github.com/Kaycee276/Chesster/commit/69bec138161cf66797a4463de73792507ab0866f))

# [1.36.0](https://github.com/Kaycee276/Chesster/compare/v1.35.0...v1.36.0) (2026-10-04)


### Features

* **backend:** migrate from Supabase to Neon PostgreSQL and Prisma ([dae00f8](https://github.com/Kaycee276/Chesster/commit/dae00f86f67a29a83cfc89bc19c93f5f393fadd0))

# [1.35.0](https://github.com/Kaycee276/Chesster/compare/v1.34.0...v1.35.0) (2026-10-04)


### Features

* **backend:** configure Prisma ORM with Supabase connection pooling and schema sync ([154e3ee](https://github.com/Kaycee276/Chesster/commit/154e3eee0f8502b73ab8fc31b2dbdeaeb267dd7b))

# [1.34.0](https://github.com/Kaycee276/Chesster/compare/v1.33.0...v1.34.0) (2026-10-04)


### Bug Fixes

* **auth:** bound challenge store with expiry sweep and capacity policy ([#391](https://github.com/Kaycee276/Chesster/issues/391)) ([81fa366](https://github.com/Kaycee276/Chesster/commit/81fa3661aa5b697b49bbfcd4c0ebba04b6808806))
* resolve build and test failures across frontend, backend, and contracts ([aff2196](https://github.com/Kaycee276/Chesster/commit/aff219652ea062df677cef2b42f580e7e1dff089))
* resolve issue [#225](https://github.com/Kaycee276/Chesster/issues/225) ([#270](https://github.com/Kaycee276/Chesster/issues/270)) ([6f36f74](https://github.com/Kaycee276/Chesster/commit/6f36f74e0e26ace0dd167325cf41dd9c7952cf63))


### Features

* **backend:** export rich PGN game records ([#393](https://github.com/Kaycee276/Chesster/issues/393)) ([5a6cdb5](https://github.com/Kaycee276/Chesster/commit/5a6cdb5953cf1bb562f388bda7030785987cf400))
* **chess:** add blindfold and fog-of-war variants ([#395](https://github.com/Kaycee276/Chesster/issues/395)) ([626a824](https://github.com/Kaycee276/Chesster/commit/626a8241dcacf8758e61981ef754dca555cf5ee5))
* **contracts:** Implement Time-Based Escrow Forfeit Protocol for Inactive Players ([5b1d670](https://github.com/Kaycee276/Chesster/commit/5b1d67027dbd7a1960cdc81ceea6029a2fea5dd5)), closes [#231](https://github.com/Kaycee276/Chesster/issues/231)
* **contracts:** Support Soroban SAC Token Allowances for Multi-Asset Wagers (USDC / EURC) ([4b75a87](https://github.com/Kaycee276/Chesster/commit/4b75a878298ffa381f3e9e5aa18e3818bcbb067f)), closes [#232](https://github.com/Kaycee276/Chesster/issues/232)
* coordinate lobby expiry with Soroban escrow refund ([#396](https://github.com/Kaycee276/Chesster/issues/396)) ([5a7a6c1](https://github.com/Kaycee276/Chesster/commit/5a7a6c1eca39348cbd70803cf4f94e3891afa93c)), closes [#lobby-escrow-expiry](https://github.com/Kaycee276/Chesster/issues/lobby-escrow-expiry)
* **frontend:** Build Tournament Match Ready Queue Modal and Auto-Redirect Flow ([#273](https://github.com/Kaycee276/Chesster/issues/273)) ([3ee2cc1](https://github.com/Kaycee276/Chesster/commit/3ee2cc10fc9db17db960924df60574094d838bfa)), closes [#230](https://github.com/Kaycee276/Chesster/issues/230)
* **metrics:** expose websocket telemetry for issue 294 ([#392](https://github.com/Kaycee276/Chesster/issues/392)) ([4cc634e](https://github.com/Kaycee276/Chesster/commit/4cc634e6098f1712626c04e7d5aec3dedd796fcd))
* **rating:** add Glicko-2 player updates ([#394](https://github.com/Kaycee276/Chesster/issues/394)) ([9d48da0](https://github.com/Kaycee276/Chesster/commit/9d48da0d50e13a1517b6642ccb73affd0e3f62ba))

# [1.33.0](https://github.com/Kaycee276/Chesster/compare/v1.32.0...v1.33.0) (2026-09-28)


### Features

* **contracts,ci:** bound stale match GC batches and pin GitHub Actions to commit SHAs (closes [#379](https://github.com/Kaycee276/Chesster/issues/379), closes [#380](https://github.com/Kaycee276/Chesster/issues/380)) ([2293056](https://github.com/Kaycee276/Chesster/commit/229305637594b42dd4ef394ef5abca1b0bf4aead))

# [1.32.0](https://github.com/Kaycee276/Chesster/compare/v1.31.0...v1.32.0) (2026-09-28)


### Features

* **frontend:** Create Interactive Tree Tournament Bracket Component with Live Match Links ([cf9308b](https://github.com/Kaycee276/Chesster/commit/cf9308bb893cb5cfaf28f5eb67fa33f2777d7f9a)), closes [#229](https://github.com/Kaycee276/Chesster/issues/229)

# [1.31.0](https://github.com/Kaycee276/Chesster/compare/v1.30.0...v1.31.0) (2026-09-28)


### Features

* **frontend:** add keyboard move input, leaderboard filters, disconnect banner, and PGN drag-and-drop ([197b889](https://github.com/Kaycee276/Chesster/commit/197b8891bbf3e7293d31526c8b0e60786278337b)), closes [#315](https://github.com/Kaycee276/Chesster/issues/315) [#316](https://github.com/Kaycee276/Chesster/issues/316) [#317](https://github.com/Kaycee276/Chesster/issues/317) [#318](https://github.com/Kaycee276/Chesster/issues/318)

# [1.30.0](https://github.com/Kaycee276/Chesster/compare/v1.29.0...v1.30.0) (2026-09-28)


### Bug Fixes

* **contracts:** reconcile EscrowError limits and format after upstream merge ([be8785a](https://github.com/Kaycee276/Chesster/commit/be8785a4b9d07e54dbd518df43c7dfd33c00f699))


### Features

* **contracts:** add escrow emergency drain safe-harbor with timelock delay ([f700309](https://github.com/Kaycee276/Chesster/commit/f700309c5adb0f98b98fa66cd403db440aefabd4))
* **frontend:** add streamer mode with hidden balances ([26215f0](https://github.com/Kaycee276/Chesster/commit/26215f0621178fb723988c9637997f057751fbbb))
* **frontend:** build live streamer mode with hidden wager balances, address masking, enlarged board coordinates, and stream overlay route ([8d7ef6c](https://github.com/Kaycee276/Chesster/commit/8d7ef6cfbc834c4fa66919386ed071f479d87543))
* **frontend:** Implement Multi-Language Internationalization (i18n) Framework (EN, ES, FR, ZH) ([cddc5c0](https://github.com/Kaycee276/Chesster/commit/cddc5c0daa9b42c669016560587bc8f45cfe4549))

# [1.29.0](https://github.com/Kaycee276/Chesster/compare/v1.28.0...v1.29.0) (2026-09-27)


### Features

* **security,testing:** sanitize chat XSS, rate-limit and sanitize API inputs, add frontend unit tests ([3557f66](https://github.com/Kaycee276/Chesster/commit/3557f66d096cec22f2bc14fffd31a532d56e0698))

# [1.28.0](https://github.com/Kaycee276/Chesster/compare/v1.27.0...v1.28.0) (2026-09-27)


### Features

* **security:** resolve multiple assigned security tasks (closes [#323](https://github.com/Kaycee276/Chesster/issues/323), closes [#324](https://github.com/Kaycee276/Chesster/issues/324), closes [#325](https://github.com/Kaycee276/Chesster/issues/325), closes [#326](https://github.com/Kaycee276/Chesster/issues/326)) ([d05e842](https://github.com/Kaycee276/Chesster/commit/d05e842c69213d89f331af4530f885186fa304ce))

# [1.27.0](https://github.com/Kaycee276/Chesster/compare/v1.26.0...v1.27.0) (2026-09-27)


### Features

* **backend:** Implement Real-Time Socket.io Tournament Lifecycle Events ([8d40f80](https://github.com/Kaycee276/Chesster/commit/8d40f80de44653664e82450e121732fd548adb73))

# [1.26.0](https://github.com/Kaycee276/Chesster/compare/v1.25.0...v1.26.0) (2026-09-27)


### Features

* **db:** [#319](https://github.com/Kaycee276/Chesster/issues/319) player_rating_history table, [#320](https://github.com/Kaycee276/Chesster/issues/320) referral_program and claimable_commission_ledger tables ([db5d00c](https://github.com/Kaycee276/Chesster/commit/db5d00c41ccb4f0ccded0b0e372d0fc37112c344))

# [1.25.0](https://github.com/Kaycee276/Chesster/compare/v1.24.0...v1.25.0) (2026-09-27)


### Bug Fixes

* correct workspace CI dependency paths ([99c6f5f](https://github.com/Kaycee276/Chesster/commit/99c6f5f627b10b4a747c098feb0526025926fb88))


### Features

* **backend:** Implement Distributed Lock for Move Submission using Redis Redlock - Closes [#239](https://github.com/Kaycee276/Chesster/issues/239) ([75d8595](https://github.com/Kaycee276/Chesster/commit/75d859539ce4da4cb959593a81f0e6ba6269d4cb))
* **backend:** Implement Redis Adapter for Socket.io Clustering & Horizontal Scaling - Closes [#238](https://github.com/Kaycee276/Chesster/issues/238) ([99707a0](https://github.com/Kaycee276/Chesster/commit/99707a0af4b63ea07e07b6ac9d3246004d464240))
* **backend:** Implement WebSocket Latency Telemetry and Automatic Disconnect Grace Period - Closes [#240](https://github.com/Kaycee276/Chesster/issues/240) ([9013e8f](https://github.com/Kaycee276/Chesster/commit/9013e8f7131a3ad29a4d716f80a532998d5d1fcb))
* **contracts:** Add On-Chain Event Emitting for Player Win Streak & Trophy Milestones - Closes [#237](https://github.com/Kaycee276/Chesster/issues/237) ([fbdb3ea](https://github.com/Kaycee276/Chesster/commit/fbdb3ea99636c8465445af07ee9c7af85b202185))

# [1.24.0](https://github.com/Kaycee276/Chesster/compare/v1.23.0...v1.24.0) (2026-09-27)


### Bug Fixes

* **contracts:** reconcile EscrowError limits and format after upstream merge ([40dc134](https://github.com/Kaycee276/Chesster/commit/40dc134fcd3e60d1ce1276475d7cf9ca80afc4b6))
* **contracts:** repair escrow test boundaries ([e6119ab](https://github.com/Kaycee276/Chesster/commit/e6119ab1d5f10ed13c8ecd979f83716197d6feba))
* **escrow:** resolve clippy warnings and update wasm size budget limit ([8b66ec1](https://github.com/Kaycee276/Chesster/commit/8b66ec1363eb62eecb8a7a4d3e41d181b5329468))
* repair corrupted ChessBoard and GameResultModal components ([e20b18d](https://github.com/Kaycee276/Chesster/commit/e20b18debb1f3c3d929ced4a78454d7a6769e798))


### Features

* add share match link QR code to game lobby ([44de0ef](https://github.com/Kaycee276/Chesster/commit/44de0ef1e1d3bc0e6182e631b4f6185556a31a99))
* **contracts,backend:** implement escrow features for issues [#287](https://github.com/Kaycee276/Chesster/issues/287), [#288](https://github.com/Kaycee276/Chesster/issues/288), [#289](https://github.com/Kaycee276/Chesster/issues/289), and [#290](https://github.com/Kaycee276/Chesster/issues/290) ([4e35ce1](https://github.com/Kaycee276/Chesster/commit/4e35ce17a5416b47c3be1f8233a0bd080a8a05ff))
* **contracts:** add multi-sig emergency admin recovery scheme ([e9264aa](https://github.com/Kaycee276/Chesster/commit/e9264aa48e9859da9125ad2921a37249cd73c908))
* **contracts:** implement dynamic platform fee discount for staked token holders ([efda452](https://github.com/Kaycee276/Chesster/commit/efda452d67933e78d6058b61b36a90b529d4ef22))
* **database:** implement puzzles schema, seed script, and atomic escrow settle procedure (closes [#321](https://github.com/Kaycee276/Chesster/issues/321), closes [#322](https://github.com/Kaycee276/Chesster/issues/322)) ([c758713](https://github.com/Kaycee276/Chesster/commit/c758713dec9cea5824382c23b30e12553e7a5c7a))
* show wallet XLM/SAC balances in the navbar ([67e389a](https://github.com/Kaycee276/Chesster/commit/67e389a2af87078b94e544016b8e5ce27b65df9f))

# [1.23.0](https://github.com/Kaycee276/Chesster/compare/v1.22.0...v1.23.0) (2026-09-26)


### Features

* **contracts:** implement nonce-based replay protection for player deposit signatures ([90c3515](https://github.com/Kaycee276/Chesster/commit/90c35156945a72108c3da08a139315ff95d79624))

# [1.22.0](https://github.com/Kaycee276/Chesster/compare/v1.21.0...v1.22.0) (2026-09-26)


### Bug Fixes

* **backend:** keep deletion sessions revoked ([f9af09e](https://github.com/Kaycee276/Chesster/commit/f9af09e24f847519564d28726f17afd0e0e7f352))
* **backend:** prune archived game partitions ([f70c91d](https://github.com/Kaycee276/Chesster/commit/f70c91d345c6ce34d4b8dc51c392b601c2b1415f))
* **frontend:** repair SpectatorPage and ChessBoard broken by merge conflicts ([b1566c2](https://github.com/Kaycee276/Chesster/commit/b1566c22ae2d8bd6cd83aff727c175b12fba4916))


### Features

* **#304:** Implement spectator chat slow-mode and room isolation ([11b0a18](https://github.com/Kaycee276/Chesster/commit/11b0a187f2648405a4f56c29acace2e19c4ec584)), closes [#304](https://github.com/Kaycee276/Chesster/issues/304)
* **#306:** Interactive Tactical Puzzle Solver with Hint System ([f2b0ddd](https://github.com/Kaycee276/Chesster/commit/f2b0ddd1e0aba1aafe5f218145f314e3629b5f2a)), closes [#306](https://github.com/Kaycee276/Chesster/issues/306)
* add custom sound theme packs (wood, plastic, arcade, retro 8-bit) ([f468bc1](https://github.com/Kaycee276/Chesster/commit/f468bc18399aee75a2875aac0f8b11d80bf9b2e0)), closes [#307](https://github.com/Kaycee276/Chesster/issues/307)
* add low-time warning alert with pulsing border and tick sound ([fbd8e76](https://github.com/Kaycee276/Chesster/commit/fbd8e762945fc70478b6a56550ebe9cc0099e5bc)), closes [#309](https://github.com/Kaycee276/Chesster/issues/309)
* **backend:** add account privacy redaction ([31e417f](https://github.com/Kaycee276/Chesster/commit/31e417f75e98146c90e15896ccfcbd58957aa66a))
* **backend:** add asynchronous event broadcasting ([7bfb067](https://github.com/Kaycee276/Chesster/commit/7bfb0672a4cbd944d01603eef7a3bd1f965e87f3))
* **backend:** add automated game archival ([360cb3d](https://github.com/Kaycee276/Chesster/commit/360cb3decb61b49b866e32609ba0f1de0b4ea421))
* **backend:** add daily chess puzzles ([5bcaf11](https://github.com/Kaycee276/Chesster/commit/5bcaf1168916b7722c5f9f7061f81b33215dc1fb))
* **backend:** add dynamic elo bucket expansion to matchmaking ([b0267d8](https://github.com/Kaycee276/Chesster/commit/b0267d89f8c9228bf723cdbf38400b0b9f41519e)), closes [#248](https://github.com/Kaycee276/Chesster/issues/248)
* **backend:** add match audit log export API for dispute resolution ([94f62c8](https://github.com/Kaycee276/Chesster/commit/94f62c81a1ad2aeda84dd0bc36f6018f66b58fed)), closes [#243](https://github.com/Kaycee276/Chesster/issues/243)
* **backend:** add referral commission tracking ([43347bf](https://github.com/Kaycee276/Chesster/commit/43347bfbb937561cc603bc80ded2a78fb1813c40))
* **backend:** add webhook exponential backoff and dead-letter queue ([f527e8f](https://github.com/Kaycee276/Chesster/commit/f527e8f2ebf1dce6ac1acbfd4ad22358d72b12e5)), closes [#246](https://github.com/Kaycee276/Chesster/issues/246)
* **backend:** cache user profile stats and match history in redis ([8a76331](https://github.com/Kaycee276/Chesster/commit/8a763312e68ce144d45776589d1ed48deea93dbd)), closes [#247](https://github.com/Kaycee276/Chesster/issues/247)
* **backend:** dispatch tournament notifications ([61e4e23](https://github.com/Kaycee276/Chesster/commit/61e4e23d4b2a1c1fea4bab20a3dfc55c27bc7092))
* **backend:** enforce wager geo compliance ([e6a8567](https://github.com/Kaycee276/Chesster/commit/e6a8567ee63fb7ec9c5159a740471f35fc2779e7))
* **backend:** persist anti-cheat analysis ([07b7f25](https://github.com/Kaycee276/Chesster/commit/07b7f25e0224d8037c4fee10a91a44a1daf3fcf9))
* **backend:** run stockfish bot moves in a worker thread pool ([c8519d4](https://github.com/Kaycee276/Chesster/commit/c8519d49b09fc0c06d8820a958a4346c33fcec58)), closes [#241](https://github.com/Kaycee276/Chesster/issues/241)
* **backend:** stream game replays over server-sent events ([077b6ba](https://github.com/Kaycee276/Chesster/commit/077b6ba4a199022f5deca22cc59ade19828c2e44)), closes [#245](https://github.com/Kaycee276/Chesster/issues/245)
* board social card image generator (closes [#310](https://github.com/Kaycee276/Chesster/issues/310)) ([670fc78](https://github.com/Kaycee276/Chesster/commit/670fc78f7554b60188a5e8c38fb728e8ca20f90e))
* **contracts:** Add Cryptographic Ed25519 Result Signature Verification in Escrow Settlement ([98a7a03](https://github.com/Kaycee276/Chesster/commit/98a7a030e50701788eae50c82b12cd8cfbbe5b02)), closes [#233](https://github.com/Kaycee276/Chesster/issues/233)
* **contracts:** Implement Compact Binary Serialization for Match Storage to Reduce Soroban Gas ([3738574](https://github.com/Kaycee276/Chesster/commit/3738574ca31c0fa8199728ee205dcb82d41b0f01)), closes [#234](https://github.com/Kaycee276/Chesster/issues/234)
* **contracts:** implement player elo rating commitment and proof-of-skill on stellar ([2491c28](https://github.com/Kaycee276/Chesster/commit/2491c28a8bcf9824be5300e74096389f877e4e71))
* **frontend:** add client-side stockfish evaluation bar ([5eaaca7](https://github.com/Kaycee276/Chesster/commit/5eaaca7b167d9682b87005d562fa9f06241009fc)), closes [#250](https://github.com/Kaycee276/Chesster/issues/250)
* **frontend:** add player profile page with rating history chart ([629285c](https://github.com/Kaycee276/Chesster/commit/629285c90b70c992386ab306872d91566ef3cfab)), closes [#255](https://github.com/Kaycee276/Chesster/issues/255)
* **frontend:** high-contrast accessibility board theme for low-vision players ([fde1e8f](https://github.com/Kaycee276/Chesster/commit/fde1e8f2ecb237328725c0fdf37521489cb9578b)), closes [hi#contrast](https://github.com/hi/issues/contrast) [#314](https://github.com/Kaycee276/Chesster/issues/314) [Hi#Contrast](https://github.com/Hi/issues/Contrast) [hi#contrast](https://github.com/hi/issues/contrast)
* **frontend:** keyboard shortcuts, board accessibility, wager pills, and leaderboard ([d1a3e17](https://github.com/Kaycee276/Chesster/commit/d1a3e174fa3bd09cc40fa466f1a1a8dbfce96707))
* **frontend:** move accuracy & blunder classification in post-game analysis ([2202e89](https://github.com/Kaycee276/Chesster/commit/2202e8973a4473962e577fec4bb62072d01b3eb8)), closes [#313](https://github.com/Kaycee276/Chesster/issues/313)
* implement Blindfold Mode & Peek feature (Issue [#305](https://github.com/Kaycee276/Chesster/issues/305)) ([ca248ad](https://github.com/Kaycee276/Chesster/commit/ca248ad440ffe045ff2aa33416bc1d909a44b24a))
* implement player referral dashboard (closes [#308](https://github.com/Kaycee276/Chesster/issues/308)) ([cd0eaec](https://github.com/Kaycee276/Chesster/commit/cd0eaecafed002d9891eab799e9079d6f34a3fc3))
* implement Socket.io reconnect handshake recovery with game state rehydration (issue [#303](https://github.com/Kaycee276/Chesster/issues/303)) ([b47e1ca](https://github.com/Kaycee276/Chesster/commit/b47e1cadb2caf75bb3b6c1d174930dc045807409))

# [1.21.0](https://github.com/Kaycee276/Chesster/compare/v1.20.0...v1.21.0) (2026-09-25)


### Features

* **frontend:** add right-click arrows and square highlights to the board ([23482a5](https://github.com/Kaycee276/Chesster/commit/23482a524797106a324bb80caca97d7ba830b6bc))

# [1.20.0](https://github.com/Kaycee276/Chesster/compare/v1.19.0...v1.20.0) (2026-09-25)


### Features

* harden chat and add tournament health coverage ([86b8634](https://github.com/Kaycee276/Chesster/commit/86b86341165a8f15b1bf09767ee1544daadf0abb))

# [1.19.0](https://github.com/Kaycee276/Chesster/compare/v1.18.0...v1.19.0) (2026-09-25)


### Features

* **frontend:** add network/offline connection alert banner ([86ea021](https://github.com/Kaycee276/Chesster/commit/86ea021c0077610379ee5a1666be91bffc59f52c)), closes [#256](https://github.com/Kaycee276/Chesster/issues/256)

# [1.18.0](https://github.com/Kaycee276/Chesster/compare/v1.17.0...v1.18.0) (2026-09-25)


### Features

* **backend:** add IP rate limiting for WebSocket handshakes ([25cd6c8](https://github.com/Kaycee276/Chesster/commit/25cd6c83383f2fc300031c6ba54722f7fdd7d240)), closes [#244](https://github.com/Kaycee276/Chesster/issues/244)
* **backend:** implement threefold repetition and 50-move draw detection ([8f87590](https://github.com/Kaycee276/Chesster/commit/8f87590b2c8c67956b62949eaf3396ab6d0dbb32)), closes [#242](https://github.com/Kaycee276/Chesster/issues/242)
* **frontend:** add PGN import and visual move replay analyzer ([9335a83](https://github.com/Kaycee276/Chesster/commit/9335a8358869e051ee92d8416de0e0323ddf1788))
* **frontend:** add post-game result modal with PGN copy, rematch and share ([47dfa08](https://github.com/Kaycee276/Chesster/commit/47dfa0862f640d1e747de2e4835d49e3918a38ae)), closes [#254](https://github.com/Kaycee276/Chesster/issues/254)

# [1.17.0](https://github.com/Kaycee276/Chesster/compare/v1.16.0...v1.17.0) (2026-09-25)


### Features

* add spectator reactions, themes, controls, and csrf ([7dd4527](https://github.com/Kaycee276/Chesster/commit/7dd4527b58147e74d21a8c680e287bdcc588af22))
* **frontend:** add low-time cue, autoplay unlock, and sound service tests ([7bfeda1](https://github.com/Kaycee276/Chesster/commit/7bfeda1f0fbd0c56183e6323d62972f793fe4996))
* **frontend:** add touch drag-and-drop piece movement with haptic feedback ([fb8db99](https://github.com/Kaycee276/Chesster/commit/fb8db997b82c67bb21562aa4627a487ac7d64896))

# [1.16.0](https://github.com/Kaycee276/Chesster/compare/v1.15.0...v1.16.0) (2026-09-24)


### Features

* **frontend:** build Tournament Hub screen with category filters and search ([#228](https://github.com/Kaycee276/Chesster/issues/228)) ([b83b330](https://github.com/Kaycee276/Chesster/commit/b83b330e8f32ce483b490864c0b16ab67154c1f0))

# [1.15.0](https://github.com/Kaycee276/Chesster/compare/v1.14.0...v1.15.0) (2026-09-24)


### Features

* **contracts:** Implement Batch Settlement Function for Concurrent Escrows ([516f067](https://github.com/Kaycee276/Chesster/commit/516f067e61e0ea003772db1a20078e319a528429)), closes [#236](https://github.com/Kaycee276/Chesster/issues/236)

# [1.14.0](https://github.com/Kaycee276/Chesster/compare/v1.13.0...v1.14.0) (2026-09-24)


### Features

* **tournament:** implement on-chain prize escrow, refund window, bracket seeding, and round advancement ([709f2fc](https://github.com/Kaycee276/Chesster/commit/709f2fcdf4a15c7f7a845e3b5e6b2dc8a8b9339d)), closes [#219](https://github.com/Kaycee276/Chesster/issues/219) [#220](https://github.com/Kaycee276/Chesster/issues/220) [#223](https://github.com/Kaycee276/Chesster/issues/223) [#224](https://github.com/Kaycee276/Chesster/issues/224)


### Performance Improvements

* **contracts:** optimize contract WASM size within 64 KB budget limit ([8e14730](https://github.com/Kaycee276/Chesster/commit/8e1473031ecd98a292ee3558fb3ab2ba12daa4d2))

# [1.13.0](https://github.com/Kaycee276/Chesster/compare/v1.12.0...v1.13.0) (2026-09-24)


### Features

* **backend,contracts:** match creation rate limiting, api docs, tournament rake, and disqualification slashing (closes [#151](https://github.com/Kaycee276/Chesster/issues/151), closes [#152](https://github.com/Kaycee276/Chesster/issues/152), closes [#221](https://github.com/Kaycee276/Chesster/issues/221), closes [#222](https://github.com/Kaycee276/Chesster/issues/222)) ([5ee7463](https://github.com/Kaycee276/Chesster/commit/5ee7463241d94d809d92824276a8c0e3cdaa4e6d))

# [1.12.0](https://github.com/Kaycee276/Chesster/compare/v1.11.0...v1.12.0) (2026-09-24)


### Features

* **database:** add tournament bracket and participant tables migration ([c902d26](https://github.com/Kaycee276/Chesster/commit/c902d2646daed783abd8d19d3efc736f11f20e78))

# [1.11.0](https://github.com/Kaycee276/Chesster/compare/v1.10.1...v1.11.0) (2026-09-23)


### Features

* implement contract storage TTL, allowance check, batch resolution, and theme mode ([79afb68](https://github.com/Kaycee276/Chesster/commit/79afb68966be423461f4ddf5848001784cc2c2d5)), closes [#29](https://github.com/Kaycee276/Chesster/issues/29) [#27](https://github.com/Kaycee276/Chesster/issues/27) [#25](https://github.com/Kaycee276/Chesster/issues/25) [#129](https://github.com/Kaycee276/Chesster/issues/129)

## [1.10.1](https://github.com/Kaycee276/Chesster/compare/v1.10.0...v1.10.1) (2026-09-16)


### Bug Fixes

* **database:** add existence checks for optional tables in RLS migration ([#137](https://github.com/Kaycee276/Chesster/issues/137)) ([8ee29b5](https://github.com/Kaycee276/Chesster/commit/8ee29b51e552152efa0f2a668cef684e1091a85a))

# [1.10.0](https://github.com/Kaycee276/Chesster/compare/v1.9.4...v1.10.0) (2026-09-16)


### Features

* **database:** implement Row-Level Security (RLS) policies for all Supabase tables ([#137](https://github.com/Kaycee276/Chesster/issues/137)) ([e860208](https://github.com/Kaycee276/Chesster/commit/e86020865e2ed8f493d03d71f67903745946b475))

## [1.9.4](https://github.com/Kaycee276/Chesster/compare/v1.9.3...v1.9.4) (2026-09-07)


### Bug Fixes

* resolve frontend/backend env validation and DB schema fallback for time control columns ([ff43083](https://github.com/Kaycee276/Chesster/commit/ff430839de28b409626af12cfb93029a906683c7))

## [1.9.3](https://github.com/Kaycee276/Chesster/compare/v1.9.2...v1.9.3) (2026-09-07)


### Bug Fixes

* **frontend:** remove leave game button while waiting for opponent ([601e34a](https://github.com/Kaycee276/Chesster/commit/601e34a75ec967b66afd4991c0951736647d0c3e))

## [1.9.2](https://github.com/Kaycee276/Chesster/compare/v1.9.1...v1.9.2) (2026-09-06)


### Bug Fixes

* **backend:** validate coordinator secret key gracefully and support env alias fallback keys ([cfa57d3](https://github.com/Kaycee276/Chesster/commit/cfa57d3d3da3dc160d08b71ef989cfafb87b5214))

## [1.9.1](https://github.com/Kaycee276/Chesster/compare/v1.9.0...v1.9.1) (2026-09-06)


### Bug Fixes

* **contracts:** fix clippy len_zero warning in test.rs ([90c2354](https://github.com/Kaycee276/Chesster/commit/90c235493bb3786a5957d9e7f5ca273331bf93cd))

# [1.9.0](https://github.com/Kaycee276/Chesster/compare/v1.8.0...v1.9.0) (2026-09-06)


### Bug Fixes

* **ci:** refresh backend lockfile ([41de40b](https://github.com/Kaycee276/Chesster/commit/41de40bb0e96bb7426663aa5d2aa6e18687bc1f5))
* **database:** add indexes for game and move queries ([6b76cea](https://github.com/Kaycee276/Chesster/commit/6b76ceaeb46b1e0fa9e8ec62a7fe9cc0e5656898))
* resolve smart contract compilation errors, frontend TS build, and test suite configs ([6e83092](https://github.com/Kaycee276/Chesster/commit/6e83092faa04528fb9bce38f4e65b0364eb3bb23))
* stabilize backend CI test environment ([5f306c8](https://github.com/Kaycee276/Chesster/commit/5f306c8d1a6fda90dca44151feeb664b7c44e3da))
* stabilize backend CI test environment ([42d5860](https://github.com/Kaycee276/Chesster/commit/42d58602f7bd9842b105bab003568f55867f8909))


### Features

* add configurable regional wager blocking ([eadb5c0](https://github.com/Kaycee276/Chesster/commit/eadb5c0c7cf97db4ac8d16a9041e3892390f3373))
* add escrow unresolved-match fallback ([883b464](https://github.com/Kaycee276/Chesster/commit/883b4648fafd8b4e6551cf680487f9388e8139a2))
* anti-cheat telemetry, helmet CORS/CSP, touch gestures, animation improvements ([f73de28](https://github.com/Kaycee276/Chesster/commit/f73de28185075b66218c954419a2ac5b0955aca8)), closes [#105](https://github.com/Kaycee276/Chesster/issues/105) [#106](https://github.com/Kaycee276/Chesster/issues/106) [#116](https://github.com/Kaycee276/Chesster/issues/116) [#120](https://github.com/Kaycee276/Chesster/issues/120)
* **backend:** enable websocket per-message deflate ([b6e68db](https://github.com/Kaycee276/Chesster/commit/b6e68db91eafb251114e6c2300ab256b831cb628))
* **contracts:** add emergency pause circuit breaker (issue [#22](https://github.com/Kaycee276/Chesster/issues/22)) ([910a11f](https://github.com/Kaycee276/Chesster/commit/910a11ff5ce0c9423ab607eb6bcc321ec5e1bbb4))
* **contracts:** Add match cancellation and cooperative mutual draw resolution ([#20](https://github.com/Kaycee276/Chesster/issues/20)) ([b9118cb](https://github.com/Kaycee276/Chesster/commit/b9118cba9c68ecf89ee48f5b9ab8c00d278ea1fe))
* **contracts:** Escrow security hardening — coordinator rotation, reentrancy guard, balance invariants, upgradeability ([03f1eab](https://github.com/Kaycee276/Chesster/commit/03f1eab8985b7f68dc0761fe447cef05377e4e3b)), closes [#100](https://github.com/Kaycee276/Chesster/issues/100) [#103](https://github.com/Kaycee276/Chesster/issues/103) [#104](https://github.com/Kaycee276/Chesster/issues/104) [#102](https://github.com/Kaycee276/Chesster/issues/102) [#100](https://github.com/Kaycee276/Chesster/issues/100) [#102](https://github.com/Kaycee276/Chesster/issues/102) [#103](https://github.com/Kaycee276/Chesster/issues/103) [#104](https://github.com/Kaycee276/Chesster/issues/104)
* **contracts:** Implement Dynamic Wager Scaling with Configurable Minimum & Maximum Limits ([c5d44b6](https://github.com/Kaycee276/Chesster/commit/c5d44b6e7275a0d97a7b295ad10d96d95ac334af)), closes [#23](https://github.com/Kaycee276/Chesster/issues/23)
* **contracts:** implement match expiration & auto-claim refund timeout logic ([e391bc5](https://github.com/Kaycee276/Chesster/commit/e391bc55195d745db3da1c5521eb60bb6f0fcaba)), closes [#19](https://github.com/Kaycee276/Chesster/issues/19) [#21](https://github.com/Kaycee276/Chesster/issues/21)
* **contracts:** Implement platform fee tiering and treasury vault configuration ([#19](https://github.com/Kaycee276/Chesster/issues/19)) ([b9db53c](https://github.com/Kaycee276/Chesster/commit/b9db53c606d4dc53d0f9e360c5b0179397b66ad7))
* **frontend:** add customizable piece sets and board flip toggle ([#125](https://github.com/Kaycee276/Chesster/issues/125), [#128](https://github.com/Kaycee276/Chesster/issues/128)) ([7eb1c0f](https://github.com/Kaycee276/Chesster/commit/7eb1c0f597dc163e2a79a90a50fc5e98bc4b2c4a))
* **frontend:** add in-app notification toast system for game invitations ([#126](https://github.com/Kaycee276/Chesster/issues/126)) ([bb9b515](https://github.com/Kaycee276/Chesster/commit/bb9b515ddc72cdf1b916b619e3de39ede5d3a765))
* **frontend:** add live game spectator mode with evaluation bar ([#127](https://github.com/Kaycee276/Chesster/issues/127)) ([3016823](https://github.com/Kaycee276/Chesster/commit/30168231d922694287def19f624fc660a554ed79))
* **frontend:** game playback rewind, material display, move indicators, fullscreen ([37f1312](https://github.com/Kaycee276/Chesster/commit/37f13121e26348fabc120b1ec54a14e6cfb817e8)), closes [#124](https://github.com/Kaycee276/Chesster/issues/124) [#123](https://github.com/Kaycee276/Chesster/issues/123) [#112](https://github.com/Kaycee276/Chesster/issues/112) [#109](https://github.com/Kaycee276/Chesster/issues/109)
* **frontend:** volume control, PGN/FEN export, multi-wallet, ESLint fixes ([bf7d586](https://github.com/Kaycee276/Chesster/commit/bf7d5869cd08e672b2b759892f63027cc39ec005)), closes [#107](https://github.com/Kaycee276/Chesster/issues/107) [#108](https://github.com/Kaycee276/Chesster/issues/108) [#110](https://github.com/Kaycee276/Chesster/issues/110) [#111](https://github.com/Kaycee276/Chesster/issues/111)
* moderate player chat messages ([02bc34a](https://github.com/Kaycee276/Chesster/commit/02bc34a2b9d15a52a338af62204f47f1acd575bc))

# [1.8.0](https://github.com/Kaycee276/Chesster/compare/v1.7.0...v1.8.0) (2026-08-26)


### Bug Fixes

* **database:** drop end_reason from seed (column not in canonical schema) ([c39d4c2](https://github.com/Kaycee276/Chesster/commit/c39d4c2bcabfd6aa74b8454080991fea1c73c625))
* **database:** sync package-lock with pg dependency ([7abc974](https://github.com/Kaycee276/Chesster/commit/7abc974180e5e938fff854711cb92886a0c0c4fa))


### Features

* **contracts:** Implement On-Chain Player Elo Rating Ledger Proof ([93d6acb](https://github.com/Kaycee276/Chesster/commit/93d6acba0b0e3224d05afa6f3c5c053553b1e383))
* **database:** add automated encrypted PostgreSQL backup & snapshot script ([3d93bf3](https://github.com/Kaycee276/Chesster/commit/3d93bf317bfbd291fb72ac7035f1256b0b3445f9)), closes [#119](https://github.com/Kaycee276/Chesster/issues/119)
* **database:** add idempotent seed data script for local dev & E2E ([8d7dab4](https://github.com/Kaycee276/Chesster/commit/8d7dab463dd2cc8c3a0b13d0e8f42dd4559b5973)), closes [#117](https://github.com/Kaycee276/Chesster/issues/117)
* **database:** add migration runner script with rollback support ([69dc8fa](https://github.com/Kaycee276/Chesster/commit/69dc8fa81716ab9db9174afab3fcf3458be6f719)), closes [#80](https://github.com/Kaycee276/Chesster/issues/80)
* **database:** partition games table by month on created_at (012) ([cc63e5a](https://github.com/Kaycee276/Chesster/commit/cc63e5ae83135d5a41b35b2098ba4033af287903)), closes [#118](https://github.com/Kaycee276/Chesster/issues/118)
* **frontend:** add customizable board themes (Wood, Neon, Classic, Marble) ([bca8b13](https://github.com/Kaycee276/Chesster/commit/bca8b1303e1a7ada5152d3016f159fdfaa7fc28b)), closes [#82](https://github.com/Kaycee276/Chesster/issues/82)

# [1.7.0](https://github.com/Kaycee276/Chesster/compare/v1.6.0...v1.7.0) (2026-08-26)


### Features

* **database:** add token wager transaction ledger table migration ([#79](https://github.com/Kaycee276/Chesster/issues/79)) ([d2e0c74](https://github.com/Kaycee276/Chesster/commit/d2e0c74972c0c1a45fde3947ac412f42aff503a5))

# [1.6.0](https://github.com/Kaycee276/Chesster/compare/v1.5.0...v1.6.0) (2026-08-25)


### Features

* add escrow retries whitelist and events ([c3edf69](https://github.com/Kaycee276/Chesster/commit/c3edf691b5629ebea7d0020c6767903e2d226260))
* **backend:** add daily active player and match volume aggregation service ([#69](https://github.com/Kaycee276/Chesster/issues/69)) ([8a7de90](https://github.com/Kaycee276/Chesster/commit/8a7de9056a3d5f7b393ddef6f89afedc8ee81fc8))
* **backend:** add global exception handling & Sentry error reporting middleware ([#61](https://github.com/Kaycee276/Chesster/issues/61)) ([01ac707](https://github.com/Kaycee276/Chesster/commit/01ac707ebeadc574dfb1d800bbba887aa1f9ddfa))
* **backend:** implement Elo rating update calculation service ([#66](https://github.com/Kaycee276/Chesster/issues/66)) ([01c966f](https://github.com/Kaycee276/Chesster/commit/01c966fc6553eaf72dbb25705cb0a9fa6ffe28fb))
* **backend:** Implement Matchmaking Queue with Elo-Based Rating Pairings ([4e784a8](https://github.com/Kaycee276/Chesster/commit/4e784a8cb0d42c895eb202367e5886780a1b81fd))
* **contracts:** Add Comprehensive Rustdoc Comments, Stale Match GC, and Native XLM Utilities ([2f2fd6c](https://github.com/Kaycee276/Chesster/commit/2f2fd6c5a38008459eebadf428d650e6f112dc51))
* **database:** add move history JSONB schema validation constraint ([#77](https://github.com/Kaycee276/Chesster/issues/77)) ([bb252f6](https://github.com/Kaycee276/Chesster/commit/bb252f6d1a46b1b2b5e9bfe8c786f4e26dcbfc73))
* **database:** add player match statistics aggregation trigger ([#76](https://github.com/Kaycee276/Chesster/issues/76)) ([6a745d8](https://github.com/Kaycee276/Chesster/commit/6a745d854caa09be8f5d9529ce26193645d4b222))
* **database:** add soft delete and archival partitioning migration ([#74](https://github.com/Kaycee276/Chesster/issues/74)) ([2737e83](https://github.com/Kaycee276/Chesster/commit/2737e8351c43851bca1b2a1e47cb4d955c3d96d7))
* **database:** implement match_audit_logs table for dispute resolution ([96cfa54](https://github.com/Kaycee276/Chesster/commit/96cfa54816795c760fd665d0f71ef660cd9684ea)), closes [#73](https://github.com/Kaycee276/Chesster/issues/73)

# [1.5.0](https://github.com/Kaycee276/Chesster/compare/v1.4.0...v1.5.0) (2026-08-25)


### Features

* **backend:** Add structured logging, health checks, PGN/FEN support, and Stellar indexer ([c5cfa80](https://github.com/Kaycee276/Chesster/commit/c5cfa80778f36852e50dc0f9cb5fc4e1948cc0a1))
* **backend:** implement webhook notification service for match payout confirmations ([918336a](https://github.com/Kaycee276/Chesster/commit/918336a25ec4a04dd31d937d0fc4469a0b92de61)), closes [#48](https://github.com/Kaycee276/Chesster/issues/48) [#49](https://github.com/Kaycee276/Chesster/issues/49) [#50](https://github.com/Kaycee276/Chesster/issues/50) [#51](https://github.com/Kaycee276/Chesster/issues/51)
* **contracts:** Support Multi-Token Wagers in Soroban Escrow ([0b46b92](https://github.com/Kaycee276/Chesster/commit/0b46b924fb273783ffa2265b5e348800e7526ec7))

# [1.4.0](https://github.com/Kaycee276/Chesster/compare/v1.3.0...v1.4.0) (2026-08-25)


### Features

* **backend:** Implement move validation cache, cron cleanup, paginated history, and undo protocol ([18c7696](https://github.com/Kaycee276/Chesster/commit/18c7696965358a3b01e4faf3aa2331b3d19fec7c)), closes [#60](https://github.com/Kaycee276/Chesster/issues/60) [#59](https://github.com/Kaycee276/Chesster/issues/59) [#58](https://github.com/Kaycee276/Chesster/issues/58) [#54](https://github.com/Kaycee276/Chesster/issues/54) [#60](https://github.com/Kaycee276/Chesster/issues/60) [#59](https://github.com/Kaycee276/Chesster/issues/59) [#58](https://github.com/Kaycee276/Chesster/issues/58) [#54](https://github.com/Kaycee276/Chesster/issues/54)

# [1.3.0](https://github.com/Kaycee276/Chesster/compare/v1.2.0...v1.3.0) (2026-08-24)


### Features

* **contracts:** add storage TTL auto-extension, allowance checks, dispute time-lock, and batch resolution ([807a876](https://github.com/Kaycee276/Chesster/commit/807a8769a1bca8a5e4b6d642afe41eb2843d13b9))

# [1.2.0](https://github.com/Kaycee276/Chesster/compare/v1.1.0...v1.2.0) (2026-08-24)


### Features

* **backend:** add JWT authentication middleware for profile customization ([0029b98](https://github.com/Kaycee276/Chesster/commit/0029b981153d48bc06f36b8df4f8f4f4a6143687))
* **backend:** add Stockfish AI bot opponent endpoint for single player ([7b2fc89](https://github.com/Kaycee276/Chesster/commit/7b2fc897b3fb5ba1dc09a0b6b4727029f8f72e6e))
* **backend:** Socket.io reconnect grace period + per-player clock increments ([6de060d](https://github.com/Kaycee276/Chesster/commit/6de060d2a516f26b51796569e3c0f9a7239a13ff)), closes [#43](https://github.com/Kaycee276/Chesster/issues/43) [#45](https://github.com/Kaycee276/Chesster/issues/45)

# [1.1.0](https://github.com/Kaycee276/Chesster/compare/v1.0.1...v1.1.0) (2026-08-24)


### Bug Fixes

* **escrow:** resolve clippy bool_assert_comparison warning in test.rs ([e3e5227](https://github.com/Kaycee276/Chesster/commit/e3e5227855f2554072a0ae96737a198dde03de9e))


### Features

* **contracts:** Add comprehensive escrow enhancements ([6f6c89f](https://github.com/Kaycee276/Chesster/commit/6f6c89f0830d81d4240fd52ff70fabc72923a48d)), closes [#33](https://github.com/Kaycee276/Chesster/issues/33) [#32](https://github.com/Kaycee276/Chesster/issues/32) [#31](https://github.com/Kaycee276/Chesster/issues/31) [#30](https://github.com/Kaycee276/Chesster/issues/30)
* **contracts:** implement match nonce, side betting pool, fee discount, and mutual cancellation ([d1b1e5a](https://github.com/Kaycee276/Chesster/commit/d1b1e5a2d4aa2a513a4774aa6456c0312e28337b)), closes [#34](https://github.com/Kaycee276/Chesster/issues/34) [#35](https://github.com/Kaycee276/Chesster/issues/35) [#36](https://github.com/Kaycee276/Chesster/issues/36) [#37](https://github.com/Kaycee276/Chesster/issues/37)

## [1.0.1](https://github.com/Kaycee276/Chesster/compare/v1.0.0...v1.0.1) (2026-08-24)


### Bug Fixes

* **frontend:** resolve ESLint errors and Vitest config type overload ([ca643d9](https://github.com/Kaycee276/Chesster/commit/ca643d91414696c57dfe69c20fa72fade005ff18))

# 1.0.0 (2026-08-24)


### Bug Fixes

* fix payout model ([b553e28](https://github.com/Kaycee276/Chesster/commit/b553e28575e8b6c44d542525b25faa7b8365fa57))

# Changelog

All notable changes to **Chesster** will be automatically documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
