export const SAMPLES: Record<string, object> = {
	today: {
		eyebrow: 'Tuesday, December 29',
		headline: '15:30 Dentist',
		lines: ['Then: parcel, from 16:00'],
		menu: 'Menu'
	},
	confirm: {
		headline: 'Book a table for two?',
		lines: ['Da Marco · today, 19:30'],
		choices: [
			{ id: 'yes', label: 'Yes' },
			{ id: 'no', label: 'No' },
			{ id: 'later', label: 'Later' }
		],
		focus: 2,
		menu: 'Menu'
	},
	choose: {
		eyebrow: 'Which table tonight?',
		choices: [
			{ id: 'a', label: 'Da Marco · 19:30 · 600 m' },
			{ id: 'b', label: 'Trattoria Sole · 20:00 · 1.2 km' },
			{ id: 'c', label: 'Osteria Blu · 19:00 · 2 km' }
		],
		menu: 'Menu',
		exit: 'Later'
	},
	pages: {
		eyebrow: 'Thu, 31 December',
		headline: 'Nothing else today',
		pages: [
			{ eyebrow: 'Tomorrow, 1 January', headline: '15:00 Walk', menu: 'Today' },
			{ eyebrow: 'The days after', lines: ['Sat 11:00 Brunch', 'Mon 09:30 Call'], menu: 'Today' }
		]
	},
	timer: { eyebrow: 'Pasta', headline: '8 minutes left', progress: 0.2, exit: 'Stop' }
};

/** Shown by the firmware itself, when it cannot ask the server. */
export const BUILT_IN: Record<string, object> = {
	setup: { headline: 'Set up Wi-Fi', lines: ['Connect the USB cable and', 'open the setup page.'] },
	offline: { headline: 'No connection', lines: ['Trying again on its own.'] }
};
