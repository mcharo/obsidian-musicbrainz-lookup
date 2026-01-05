import {
	App,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	TFolder,
	requestUrl,
} from "obsidian";

interface FieldMapping {
	mbField: string;
	noteProperty: string;
	enabled: boolean;
}

interface MusicBrainzLookupSettings {
	targetFolders: string[];
	mbidProperty: string;
	renameNotes: boolean;
	newNoteFolder: string;
	templateFile: string;
	preferredCountry: string;
	preferredFormat: string;
	fieldMappings: FieldMapping[];
}

const DEFAULT_SETTINGS: MusicBrainzLookupSettings = {
	targetFolders: ["Albums"],
	mbidProperty: "mbid",
	renameNotes: false,
	newNoteFolder: "Albums",
	templateFile: "",
	preferredCountry: "XW",
	preferredFormat: "Digital Media",
	fieldMappings: [
		{ mbField: "title", noteProperty: "title", enabled: true },
		{ mbField: "artist", noteProperty: "artist", enabled: true },
		{ mbField: "date", noteProperty: "release_date", enabled: true },
		{ mbField: "country", noteProperty: "country", enabled: true },
		{ mbField: "label", noteProperty: "label", enabled: true },
		{ mbField: "catalog_number", noteProperty: "catalog_number", enabled: false },
		{ mbField: "barcode", noteProperty: "barcode", enabled: false },
		{ mbField: "status", noteProperty: "status", enabled: false },
		{ mbField: "type", noteProperty: "type", enabled: true },
		{ mbField: "format", noteProperty: "format", enabled: true },
		{ mbField: "tracks", noteProperty: "tracks", enabled: true },
		{ mbField: "track_count", noteProperty: "track_count", enabled: true },
		{ mbField: "genres", noteProperty: "genres", enabled: true },
		{ mbField: "mb_url", noteProperty: "mb_url", enabled: true },
		{ mbField: "mb_release_group_url", noteProperty: "mb_release_group_url", enabled: false },
	],
};

// MusicBrainz API response types
interface MBArtistCredit {
	name: string;
	artist: {
		id: string;
		name: string;
		"sort-name": string;
	};
	joinphrase?: string;
}

interface MBLabelInfo {
	"catalog-number"?: string;
	label?: {
		id: string;
		name: string;
	};
}

interface MBTrack {
	id: string;
	number: string;
	title: string;
	length?: number;
	position: number;
}

interface MBMedia {
	position: number;
	format?: string;
	"track-count": number;
	tracks?: MBTrack[];
}

interface MBReleaseGroup {
	id: string;
	title: string;
	"primary-type"?: string;
	"secondary-types"?: string[];
}

// Release group API response (includes embedded releases when requested)
interface MBReleaseGroupResponse {
	id: string;
	title: string;
	"primary-type"?: string;
	"secondary-types"?: string[];
	"artist-credit"?: MBArtistCredit[];
	genres?: MBGenre[];
	releases?: MBEmbeddedRelease[];
	"first-release-date"?: string;
	error?: string;
}

// Embedded release in release group response (limited fields)
interface MBEmbeddedRelease {
	id: string;
	title: string;
	date?: string;
	country?: string;
	status?: string;
	packaging?: string;
	barcode?: string;
	"release-events"?: Array<{
		date?: string;
		area?: {
			"iso-3166-1-codes"?: string[];
		};
	}>;
}

// Combined data from release group + release lookups
interface MBCombinedData {
	release: MBReleaseResponse;
	releaseGroup?: MBReleaseGroupResponse;
}

interface MBGenre {
	name: string;
	count: number;
}

interface MBReleaseResponse {
	id: string;
	title: string;
	date?: string;
	country?: string;
	barcode?: string;
	status?: string;
	packaging?: string;
	"artist-credit"?: MBArtistCredit[];
	"label-info"?: MBLabelInfo[];
	media?: MBMedia[];
	"release-group"?: MBReleaseGroup;
	genres?: MBGenre[];
	error?: string;
}

export default class MusicBrainzLookupPlugin extends Plugin {
	settings: MusicBrainzLookupSettings = DEFAULT_SETTINGS;

	async onload() {
		await this.loadSettings();

		this.addCommand({
			id: "sync-all-albums",
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			name: "Sync all notes from MusicBrainz",
			callback: () => this.syncAllAlbums(),
		});

		this.addCommand({
			id: "sync-current-note",
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			name: "Sync current note from MusicBrainz",
			callback: () => this.syncCurrentNote(),
		});

		this.addCommand({
			id: "create-note-from-mbid",
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			name: "Create new note from MusicBrainz ID",
			callback: () => this.promptForNewNote(),
		});

		this.addSettingTab(new MusicBrainzLookupSettingTab(this.app, this));
	}

	async loadSettings() {
		const data = (await this.loadData()) as MusicBrainzLookupSettings & {
			targetFolder?: string;
		};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);

		// Migrate old single targetFolder to targetFolders array
		if (data?.targetFolder && !data?.targetFolders) {
			this.settings.targetFolders = [data.targetFolder];
		}

		// Merge any new default field mappings that might have been added
		const existingFields = new Set(
			this.settings.fieldMappings.map((m) => m.mbField)
		);
		for (const defaultMapping of DEFAULT_SETTINGS.fieldMappings) {
			if (!existingFields.has(defaultMapping.mbField)) {
				this.settings.fieldMappings.push({ ...defaultMapping });
			}
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	async syncCurrentNote() {
		const activeFile = this.app.workspace.getActiveFile();
		if (!activeFile) {
			new Notice("No active file");
			return;
		}

		if (activeFile.extension !== "md") {
			new Notice("Active file is not a Markdown file");
			return;
		}

		await this.syncNote(activeFile);
	}

	promptForNewNote() {
		new MBIDInputModal(
			this.app,
			this.settings,
			(input, country, format) => {
				void this.createNoteFromMBID(input, { country, format });
			}
		).open();
	}

	/**
	 * Parse an MBID from either a raw UUID or a MusicBrainz URL
	 * Supports release and release-group URLs
	 * Returns the MBID or null if invalid
	 */
	parseMBID(input: string): string | null {
		const trimmed = input.trim();
		const uuidRegex =
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

		console.debug("[MusicBrainz Lookup] Parsing input:", trimmed);

		// Try to extract from URL first
		// Examples:
		//   https://musicbrainz.org/release-group/b6923fdb-2f07-49f0-9adc-3dc2275af0da/details
		//   https://musicbrainz.org/release/9949992c-e8e3-4cc3-8623-6cc1d6920d32
		const urlMatch = trimmed.match(
			/musicbrainz\.org\/(?:release-group|release)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
		);
		if (urlMatch?.[1]) {
			console.debug("[MusicBrainz Lookup] Extracted from URL:", urlMatch[1]);
			return urlMatch[1];
		}

		// Check if it's a valid MBID format directly
		if (uuidRegex.test(trimmed)) {
			console.debug("[MusicBrainz Lookup] Valid MBID:", trimmed);
			return trimmed;
		}

		console.debug("[MusicBrainz Lookup] Failed to parse MBID from input");
		return null;
	}

	async createNoteFromMBID(
		input: string,
		options?: { country?: string; format?: string }
	): Promise<void> {
		// Parse MBID from input (supports both IDs and URLs)
		const mbid = this.parseMBID(input);
		if (!mbid) {
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			new Notice("Invalid MBID or URL");
			return;
		}

		// Fetch data first to get title for filename
		// eslint-disable-next-line obsidianmd/ui/sentence-case
		new Notice("Fetching data from MusicBrainz...");
		const data = await this.fetchMusicBrainzData(mbid, options);
		if (!data) {
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			new Notice("Could not fetch data from MusicBrainz");
			return;
		}

		// Build artist string for filename
		const artistCredits = data.release["artist-credit"];
		let artistString = "Unknown Artist";
		if (artistCredits?.length) {
			artistString = "";
			for (const credit of artistCredits) {
				artistString += credit.artist.name;
				if (credit.joinphrase) {
					artistString += credit.joinphrase;
				}
			}
		}

		const title = data.release.title || "Untitled";
		const filename = this.sanitizeFilename(`${artistString} - ${title}`);

		// Ensure folder exists
		const folderPath = this.settings.newNoteFolder || "Albums";
		let folder = this.app.vault.getAbstractFileByPath(folderPath);
		if (!folder) {
			try {
				await this.app.vault.createFolder(folderPath);
				folder = this.app.vault.getAbstractFileByPath(folderPath);
			} catch (e) {
				console.error("Failed to create folder:", e);
				new Notice(`Failed to create folder: ${folderPath}`);
				return;
			}
		}

		// Check if file already exists
		const filePath = `${folderPath}/${filename}.md`;
		if (this.app.vault.getAbstractFileByPath(filePath)) {
			new Notice(`Note already exists: ${filename}`);
			return;
		}

		// Get template content if configured
		let content = "";
		if (this.settings.templateFile) {
			const templateFile = this.app.vault.getAbstractFileByPath(
				this.settings.templateFile
			);
			if (templateFile instanceof TFile) {
				content = await this.app.vault.read(templateFile);
			} else {
				console.warn(`Template file not found: ${this.settings.templateFile}`);
			}
		}

		// Ensure content has frontmatter with MBID
		content = this.insertOrReplaceMBID(content, mbid);

		// Create the note
		try {
			const file = await this.app.vault.create(filePath, content);
			new Notice(`Created: ${filename}`);

			// Open the new note
			await this.app.workspace.getLeaf().openFile(file);

			// Update frontmatter with all fields (we already have the data)
			await this.updateNoteFrontmatter(file, data);

			// Rename if setting is enabled (filename already has Artist - Title,
			// but this ensures consistency with sync behavior)
			if (this.settings.renameNotes) {
				await this.renameNoteToArtistTitle(file, data);
			}
		} catch (e) {
			console.error("Failed to create note:", e);
			new Notice("Failed to create note");
		}
	}

	async syncAllAlbums() {
		if (this.settings.targetFolders.length === 0) {
			new Notice("Please configure at least one target folder in settings");
			return;
		}

		const files: TFile[] = [];
		const missingFolders: string[] = [];

		for (const folderPath of this.settings.targetFolders) {
			const folder = this.app.vault.getAbstractFileByPath(folderPath);
			if (!folder || !(folder instanceof TFolder)) {
				missingFolders.push(folderPath);
				continue;
			}
			files.push(...this.getMarkdownFilesRecursively(folder));
		}

		if (missingFolders.length > 0) {
			new Notice(`Folders not found: ${missingFolders.join(", ")}`);
		}

		if (files.length === 0) {
			new Notice("No Markdown files found in target folders");
			return;
		}

		new Notice(`Starting sync for ${files.length} files...`);

		let synced = 0;
		let skipped = 0;
		let errors = 0;

		for (const file of files) {
			try {
				const result = await this.syncNote(file, true);
				if (result === "synced") synced++;
				else if (result === "skipped") skipped++;
				else errors++;
			} catch (e) {
				console.error(`Error syncing ${file.path}:`, e);
				errors++;
			}
			// Rate limiting - MusicBrainz requires max 1 request per second
			await this.sleep(1100);
		}

		new Notice(
			`Sync complete: ${synced} synced, ${skipped} skipped, ${errors} errors`
		);
	}

	getMarkdownFilesRecursively(folder: TFolder): TFile[] {
		const files: TFile[] = [];
		for (const child of folder.children) {
			if (child instanceof TFile && child.extension === "md") {
				files.push(child);
			} else if (child instanceof TFolder) {
				files.push(...this.getMarkdownFilesRecursively(child));
			}
		}
		return files;
	}

	async syncNote(
		file: TFile,
		silent = false
	): Promise<"synced" | "skipped" | "error"> {
		const cache = this.app.metadataCache.getFileCache(file);
		const frontmatter = cache?.frontmatter;

		if (!frontmatter) {
			if (!silent) new Notice(`No frontmatter found in ${file.name}`);
			return "skipped";
		}

		const mbid = frontmatter[this.settings.mbidProperty] as string | undefined;
		if (!mbid) {
			if (!silent)
				new Notice(
					`No ${this.settings.mbidProperty} property found in ${file.name}`
				);
			return "skipped";
		}

		// Validate MBID format (UUID)
		const uuidRegex =
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
		if (!uuidRegex.test(mbid)) {
			if (!silent) new Notice(`Invalid MBID format in ${file.name}`);
			return "error";
		}

		try {
			const data = await this.fetchMusicBrainzData(mbid);
			if (!data) {
				// eslint-disable-next-line obsidianmd/ui/sentence-case
				if (!silent) new Notice("Could not fetch data from MusicBrainz");
				return "error";
			}

			await this.updateNoteFrontmatter(file, data);
			
			// Rename note if setting is enabled
			if (this.settings.renameNotes) {
				await this.renameNoteToArtistTitle(file, data);
			}
			
			if (!silent) new Notice(`Synced: ${file.name}`);
			return "synced";
		} catch (e) {
			console.error(`Error fetching MusicBrainz data for ${mbid}:`, e);
			if (!silent) new Notice(`Error syncing ${file.name}`);
			return "error";
		}
	}

	private get userAgent(): string {
		return "ObsidianMusicBrainzLookup/1.0.0 (https://github.com/mcharo/obsidian-musicbrainz-lookup)";
	}

	async fetchMusicBrainzData(
		mbid: string,
		options?: { country?: string; format?: string }
	): Promise<MBCombinedData | null> {
		// First, try to fetch as a release group (preferred for genre data)
		const releaseGroupData = await this.fetchReleaseGroup(mbid);
		if (releaseGroupData && !releaseGroupData.error && releaseGroupData.releases?.length) {
			// Pick the best release from the embedded releases
			const bestRelease = this.selectBestRelease(releaseGroupData.releases, options);
			
			// Fetch full release details
			await this.sleep(1100); // Rate limit
			const fullRelease = await this.fetchRelease(bestRelease.id);
			if (!fullRelease || fullRelease.error) {
				console.error(`Failed to fetch release details for ${bestRelease.id}`);
				return null;
			}

			return {
				release: fullRelease,
				releaseGroup: releaseGroupData,
			};
		}

		// If release group fetch failed, try as a direct release
		if (releaseGroupData) {
			// Release group fetch succeeded but had no releases - wait before next request
			await this.sleep(1100);
		}
		console.debug(`Release group lookup failed for ${mbid}, trying as release...`);
		
		const releaseData = await this.fetchRelease(mbid);
		if (!releaseData || releaseData.error) {
			console.error(`Neither release group nor release found for ${mbid}`);
			return null;
		}

		return {
			release: releaseData,
		};
	}

	async fetchReleaseGroup(mbid: string): Promise<MBReleaseGroupResponse | null> {
		// Include releases so we can pick the best one, plus genres
		const inc = "releases+genres+artist-credits";
		const url = `https://musicbrainz.org/ws/2/release-group/${encodeURIComponent(mbid)}?fmt=json&inc=${inc}`;

		try {
			const response = await requestUrl({
				url,
				headers: {
					"User-Agent": this.userAgent,
					Accept: "application/json",
				},
			});
			return response.json as MBReleaseGroupResponse;
		} catch (e) {
			console.debug("MusicBrainz release-group API request failed:", e);
			return null;
		}
	}

	async fetchRelease(mbid: string): Promise<MBReleaseResponse | null> {
		const inc = "artist-credits+labels+recordings+release-groups+genres";
		const url = `https://musicbrainz.org/ws/2/release/${encodeURIComponent(mbid)}?fmt=json&inc=${inc}`;

		try {
			const response = await requestUrl({
				url,
				headers: {
					"User-Agent": this.userAgent,
					Accept: "application/json",
				},
			});
			return response.json as MBReleaseResponse;
		} catch (e) {
			console.error("MusicBrainz release API request failed:", e);
			return null;
		}
	}

	/**
	 * Select the best release from a list based on user preferences
	 */
	selectBestRelease(
		releases: MBEmbeddedRelease[],
		options?: { country?: string; format?: string }
	): MBEmbeddedRelease {
		// Options override settings if provided
		const preferredCountry = options?.country || this.settings.preferredCountry || "XW";
		const preferredFormat = options?.format || this.settings.preferredFormat || "Digital Media";

		const scored = releases.map((release) => {
			let score = 0;

			// Check country/area from release events
			const areas: string[] = [];
			for (const event of release["release-events"] || []) {
				const codes = event.area?.["iso-3166-1-codes"] || [];
				areas.push(...codes);
			}
			// Also check top-level country
			if (release.country) {
				areas.push(release.country);
			}

			// Preferred country gets highest score
			if (areas.includes(preferredCountry)) {
				score += 50;
			} else if (areas.includes("XW")) {
				// Worldwide is always a good fallback
				score += 40;
			}

			// Check format preference
			// "Digital Media" releases typically have packaging "None"
			const isDigital = release.packaging === "None";
			if (preferredFormat === "Digital Media" && isDigital) {
				score += 30;
			} else if (preferredFormat !== "Digital Media" && !isDigital) {
				// For physical formats, we can't determine exact format from embedded release
				// but at least prefer physical over digital
				score += 20;
			}

			// Official releases preferred
			if (release.status === "Official") {
				score += 10;
			}

			// Prefer releases with dates (more complete data)
			if (release.date) {
				score += 5;
			}

			return { release, score };
		});

		// Sort by score descending and return the best
		scored.sort((a, b) => b.score - a.score);
		
		const best = scored[0];
		if (best) {
			console.debug(`[MusicBrainz Lookup] Selected release: ${best.release.title} (${best.release.country ?? "no country"}, packaging: ${best.release.packaging ?? "unknown"}, score: ${best.score})`);
			return best.release;
		}
		
		// Fallback - should never happen since caller checks releases.length
		return releases[0] as MBEmbeddedRelease;
	}

	async updateNoteFrontmatter(file: TFile, data: MBCombinedData) {
		await this.app.fileManager.processFrontMatter(
			file,
			(frontmatter: Record<string, unknown>) => {
				for (const mapping of this.settings.fieldMappings) {
					if (!mapping.enabled) continue;

					const value = this.extractField(mapping.mbField, data);
					if (value !== undefined && value !== null && value !== "") {
						frontmatter[mapping.noteProperty] = value;
					}
				}
			}
		);
	}

	/**
	 * Rename the note to "Artist - Title" format
	 */
	async renameNoteToArtistTitle(file: TFile, data: MBCombinedData): Promise<void> {
		const release = data.release;
		const artistCredits = release["artist-credit"];
		
		if (!artistCredits?.length || !release.title) {
			return;
		}

		// Build artist string using joinphrase (e.g., "Artist1 feat. Artist2")
		let artistString = "";
		for (const credit of artistCredits) {
			artistString += credit.artist.name;
			if (credit.joinphrase) {
				artistString += credit.joinphrase;
			}
		}

		const newBaseName = this.sanitizeFilename(`${artistString} - ${release.title}`);
		const currentBaseName = file.basename;

		// Skip if name is already correct
		if (currentBaseName === newBaseName) {
			return;
		}

		// Build new path
		const newPath = file.parent 
			? `${file.parent.path}/${newBaseName}.md`
			: `${newBaseName}.md`;

		try {
			await this.app.fileManager.renameFile(file, newPath);
			console.debug(`Renamed: "${currentBaseName}" → "${newBaseName}"`);
		} catch (e) {
			console.error("Failed to rename file:", e);
		}
	}

	/**
	 * Sanitize a string for use as a filename
	 * Removes/replaces characters that are invalid on Windows, macOS, and Linux
	 */
	sanitizeFilename(name: string): string {
		// Characters not allowed in filenames on various OSes: \ / : * ? " < > |
		// Also remove control characters and leading/trailing whitespace
		return name
			.replace(/[\\/:*?"<>|]/g, "-")  // Replace invalid chars with dash
			.replace(/\s+/g, " ")            // Normalize whitespace
			.replace(/^\.+/, "")             // Remove leading dots
			.replace(/\.+$/, "")             // Remove trailing dots
			.replace(/-+/g, "-")             // Collapse multiple dashes
			.trim()
			.substring(0, 200);              // Limit length for filesystem safety
	}

	/**
	 * Insert or replace MBID in content frontmatter
	 * - If no frontmatter, creates one with the MBID
	 * - If frontmatter exists but no MBID property, adds it
	 * - If MBID property exists (from template), replaces its value
	 */
	insertOrReplaceMBID(content: string, mbid: string): string {
		const prop = this.settings.mbidProperty;
		
		// No frontmatter - create one
		if (!content.startsWith("---")) {
			return `---\n${prop}: ${mbid}\n---\n\n${content}`;
		}

		// Find the end of frontmatter
		const endMatch = content.match(/^---\n([\s\S]*?)\n---/);
		if (!endMatch?.[1]) {
			// Malformed frontmatter, just prepend
			return `---\n${prop}: ${mbid}\n---\n\n${content}`;
		}

		const frontmatterContent = endMatch[1];
		
		// Check if MBID property already exists in frontmatter
		// Match: "mbid: value" or "mbid:" (empty) at start of line
		const propRegex = new RegExp(`^${this.escapeRegex(prop)}:.*$`, "m");
		
		if (propRegex.test(frontmatterContent)) {
			// Replace existing MBID value
			const updatedFrontmatter = frontmatterContent.replace(
				propRegex,
				`${prop}: ${mbid}`
			);
			return content.replace(
				/^---\n[\s\S]*?\n---/,
				`---\n${updatedFrontmatter}\n---`
			);
		} else {
			// Add MBID to beginning of frontmatter
			return content.replace(
				/^---\n/,
				`---\n${prop}: ${mbid}\n`
			);
		}
	}

	/**
	 * Escape special regex characters in a string
	 */
	escapeRegex(str: string): string {
		return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	}

	/**
	 * Extract a field value from the MusicBrainz combined data
	 */
	extractField(
		field: string,
		data: MBCombinedData
	): string | number | string[] | undefined {
		const release = data.release;
		const releaseGroup = data.releaseGroup;

		switch (field) {
			case "title":
				return release.title;

			case "artist":
				if (!release["artist-credit"]?.length) return undefined;
				// Return array of wiki-links for each artist
				return release["artist-credit"].map((ac) => `[[${ac.artist.name}]]`);

			case "date":
				return release.date || undefined;

			case "country":
				return release.country || undefined;

			case "barcode":
				return release.barcode || undefined;

			case "status":
				return release.status || undefined;

			case "type": {
				// Prefer release group data if available
				const rg = releaseGroup ?? release["release-group"];
				if (!rg) return undefined;
				const types: string[] = [];
				if (rg["primary-type"]) types.push(rg["primary-type"]);
				if (rg["secondary-types"]) types.push(...rg["secondary-types"]);
				return types.length > 0 ? types.join(", ") : undefined;
			}

			case "label":
				if (!release["label-info"]?.length) return undefined;
				// Return array of wiki-links for labels
				return release["label-info"]
					.filter((li) => li.label?.name)
					.map((li) => `[[${li.label!.name}]]`);

			case "catalog_number": {
				if (!release["label-info"]?.length) return undefined;
				const catalogNumbers = release["label-info"]
					.filter((li) => li["catalog-number"])
					.map((li) => li["catalog-number"]!);
				return catalogNumbers.length > 0 ? catalogNumbers.join(", ") : undefined;
			}

			case "format": {
				if (!release.media?.length) return undefined;
				const formats = [
					...new Set(release.media.map((m) => m.format).filter(Boolean)),
				];
				return formats.length > 0 ? formats.join(", ") : undefined;
			}

			case "tracks": {
				if (!release.media?.length) return undefined;
				const tracks: string[] = [];
				for (const medium of release.media) {
					if (!medium.tracks) continue;
					for (const track of medium.tracks) {
						const duration = track.length
							? ` (${this.formatDuration(track.length)})`
							: "";
						tracks.push(`${track.number}. ${track.title}${duration}`);
					}
				}
				return tracks.length > 0 ? tracks : undefined;
			}

			case "track_count":
				if (!release.media?.length) return undefined;
				return release.media.reduce((sum, m) => sum + m["track-count"], 0);

			case "genres": {
				// Prefer genres from release group (more complete), fall back to release genres
				const genres = releaseGroup?.genres ?? release.genres;
				if (!genres?.length) return undefined;
				// Return array of wiki-links for genres, sorted by count
				return genres
					.sort((a, b) => b.count - a.count)
					.map((g) => `[[${g.name}]]`);
			}

			case "mb_url":
				return `https://musicbrainz.org/release/${release.id}`;

			case "mb_release_group_url": {
				const rgId = releaseGroup?.id ?? release["release-group"]?.id;
				if (!rgId) return undefined;
				return `https://musicbrainz.org/release-group/${rgId}`;
			}

			default:
				return undefined;
		}
	}

	/**
	 * Format milliseconds duration as mm:ss
	 */
	formatDuration(ms: number): string {
		const totalSeconds = Math.floor(ms / 1000);
		const minutes = Math.floor(totalSeconds / 60);
		const seconds = totalSeconds % 60;
		return `${minutes}:${seconds.toString().padStart(2, "0")}`;
	}

	sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
}

/**
 * Modal for inputting a MusicBrainz ID with optional preferences
 */
class MBIDInputModal extends Modal {
	onSubmit: (mbid: string, country: string, format: string) => void;
	settings: MusicBrainzLookupSettings;
	inputEl: HTMLInputElement | null = null;
	countryEl: HTMLInputElement | null = null;
	formatEl: HTMLSelectElement | null = null;

	constructor(
		app: App,
		settings: MusicBrainzLookupSettings,
		onSubmit: (mbid: string, country: string, format: string) => void
	) {
		super(app);
		this.settings = settings;
		this.onSubmit = onSubmit;
	}

	onOpen() {
		const { contentEl } = this;
		
		// eslint-disable-next-line obsidianmd/ui/sentence-case
		contentEl.createEl("h3", { text: "Create note from MusicBrainz" });
		
		contentEl.createEl("p", {
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			text: "Enter an MBID or paste a MusicBrainz URL.",
			cls: "setting-item-description",
		});

		const inputContainer = contentEl.createDiv({ cls: "musicbrainz-mbid-input-container" });
		
		this.inputEl = inputContainer.createEl("input", {
			type: "text",
			placeholder: "MBID or https://musicbrainz.org/release/...",
			cls: "musicbrainz-mbid-input",
		});

		// Handle Enter key on main input
		this.inputEl.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				this.submit();
			}
		});

		// Preferences section
		const prefsContainer = contentEl.createDiv({ cls: "musicbrainz-prefs-container" });
		
		// Country preference
		const countryRow = prefsContainer.createDiv({ cls: "musicbrainz-pref-row" });
		countryRow.createEl("label", { text: "Country" });
		this.countryEl = countryRow.createEl("input", {
			type: "text",
			placeholder: "XW",
			cls: "musicbrainz-pref-input",
		});
		this.countryEl.value = this.settings.preferredCountry || "XW";

		// Format preference
		const formatRow = prefsContainer.createDiv({ cls: "musicbrainz-pref-row" });
		formatRow.createEl("label", { text: "Format" });
		this.formatEl = formatRow.createEl("select", {
			cls: "musicbrainz-pref-select dropdown",
		});
		
		const formats = ["Digital Media", "CD", "Vinyl", "Cassette", "Other"];
		for (const format of formats) {
			const option = this.formatEl.createEl("option", { value: format, text: format });
			if (format === (this.settings.preferredFormat || "Digital Media")) {
				option.selected = true;
			}
		}

		const buttonContainer = contentEl.createDiv({ cls: "musicbrainz-button-container" });

		const cancelBtn = buttonContainer.createEl("button", { text: "Cancel" });
		cancelBtn.addEventListener("click", () => this.close());

		const submitBtn = buttonContainer.createEl("button", {
			text: "Create note",
			cls: "mod-cta",
		});
		submitBtn.addEventListener("click", () => this.submit());

		// Focus input
		this.inputEl.focus();
	}

	submit() {
		const value = this.inputEl?.value.trim();
		const country = this.countryEl?.value.trim() || "XW";
		const format = this.formatEl?.value || "Digital Media";
		
		if (value) {
			this.close();
			this.onSubmit(value, country, format);
		} else {
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			new Notice("Please enter an MBID or URL");
		}
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

class MusicBrainzLookupSettingTab extends PluginSettingTab {
	plugin: MusicBrainzLookupPlugin;

	constructor(app: App, plugin: MusicBrainzLookupPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("p", {
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			text: "Sync album metadata from MusicBrainz. No API key required.",
			cls: "setting-item-description",
		});

		new Setting(containerEl)
			.setName("Target folders")
			.setDesc("Folders containing your album notes (one per line)")
			.addTextArea((text) =>
				text
					// eslint-disable-next-line obsidianmd/ui/sentence-case
					.setPlaceholder("Albums\nMusic")
					.setValue(this.plugin.settings.targetFolders.join("\n"))
					.onChange(async (value) => {
						this.plugin.settings.targetFolders = value
							.split("\n")
							.map((f) => f.trim())
							.filter((f) => f.length > 0);
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setName("MusicBrainz ID property")
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setDesc("The frontmatter property containing the MBID (release group or release)")
			.addText((text) =>
				text
					// eslint-disable-next-line obsidianmd/ui/sentence-case
					.setPlaceholder("mbid")
					.setValue(this.plugin.settings.mbidProperty)
					.onChange(async (value) => {
						this.plugin.settings.mbidProperty = value || "mbid";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Rename notes")
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setDesc("Rename notes to 'Artist - Title' format after syncing")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.renameNotes)
					.onChange(async (value) => {
						this.plugin.settings.renameNotes = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Release preferences")
			.setDesc("When a release group has multiple releases, these preferences determine which one is selected")
			.setHeading();

		new Setting(containerEl)
			.setName("Preferred country")
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setDesc("ISO country code (e.g., XW for Worldwide, US, GB, DE, JP)")
			.addText((text) =>
				text
					.setPlaceholder("XW")
					.setValue(this.plugin.settings.preferredCountry)
					.onChange(async (value) => {
						this.plugin.settings.preferredCountry = value.toUpperCase() || "XW";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Preferred format")
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setDesc("Preferred release format (Digital Media, CD, Vinyl, Cassette, etc.)")
			.addDropdown((dropdown) => {
				// eslint-disable-next-line obsidianmd/ui/sentence-case
				dropdown.addOption("Digital Media", "Digital Media");
				dropdown.addOption("CD", "CD");
				dropdown.addOption("Vinyl", "Vinyl");
				dropdown.addOption("Cassette", "Cassette");
				dropdown.addOption("Other", "Other physical format");
				dropdown.setValue(this.plugin.settings.preferredFormat);
				dropdown.onChange(async (value) => {
					this.plugin.settings.preferredFormat = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("New note creation")
			// eslint-disable-next-line obsidianmd/ui/sentence-case
			.setDesc("Settings for the 'Create new note from MusicBrainz ID' command")
			.setHeading();

		new Setting(containerEl)
			.setName("New note folder")
			.setDesc("Folder where new notes will be created")
			.addText((text) =>
				text
					.setPlaceholder("Albums")
					.setValue(this.plugin.settings.newNoteFolder)
					.onChange(async (value) => {
						this.plugin.settings.newNoteFolder = value || "Albums";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Template file")
			.setDesc("Optional template file path (leave empty for no template)")
			.addText((text) =>
				text
					.setPlaceholder("Templates/Album.md")
					.setValue(this.plugin.settings.templateFile)
					.onChange(async (value) => {
						this.plugin.settings.templateFile = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Field mappings")
			.setDesc(
				// eslint-disable-next-line obsidianmd/ui/sentence-case
				"Configure which MusicBrainz fields to sync and their property names in your notes."
			)
			.setHeading();

		const mappingsContainer = containerEl.createDiv({
			cls: "musicbrainz-lookup-mappings",
		});

		for (const mapping of this.plugin.settings.fieldMappings) {
			const mappingEl = mappingsContainer.createDiv({
				cls: "musicbrainz-lookup-mapping",
			});

			new Setting(mappingEl)
				.setName(this.getFieldDisplayName(mapping.mbField))
				.setDesc(`Maps to property: ${mapping.noteProperty}`)
				.addToggle((toggle) =>
					toggle.setValue(mapping.enabled).onChange(async (value) => {
						mapping.enabled = value;
						await this.plugin.saveSettings();
					})
				)
				.addText((text) =>
					text
						.setPlaceholder(mapping.mbField.toLowerCase())
						.setValue(mapping.noteProperty)
						.onChange(async (value) => {
							mapping.noteProperty = value || mapping.mbField.toLowerCase();
							await this.plugin.saveSettings();
						})
				);
		}
	}

	/**
	 * Get a human-readable display name for a field
	 */
	getFieldDisplayName(field: string): string {
		const displayNames: Record<string, string> = {
			title: "Title",
			artist: "Artist(s)",
			date: "Release date",
			country: "Country",
			label: "Label(s)",
			catalog_number: "Catalog number",
			barcode: "Barcode",
			status: "Status",
			type: "Release type",
			format: "Format",
			tracks: "Track list",
			track_count: "Track count",
			genres: "Genres",
			mb_url: "MusicBrainz release URL",
			mb_release_group_url: "MusicBrainz release group URL",
		};
		return displayNames[field] || field;
	}
}
