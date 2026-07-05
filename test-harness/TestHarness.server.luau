-- PlayerOps DataStore test harness. No gameplay, data generation only.
-- Place as a Script in ServerScriptService.
-- Requires the ProfileStore ModuleScript (by loleris) at ServerScriptService/ProfileStore:
-- https://github.com/MadStudioRoblox/ProfileStore

local Players = game:GetService("Players")
local ServerScriptService = game:GetService("ServerScriptService")
local HttpService = game:GetService("HttpService")

local ProfileStore = require(ServerScriptService.ProfileStore)

local ADMIN_USER_ID = 0 -- replace with your UserId before publishing

local COINS_PER_MINUTE = 50

local PROFILE_TEMPLATE = {
	coins = 100,
	level = 1,
	inventory = { "sword" },
	joinCount = 0,
}

local PlayerStore = ProfileStore.New("PlayerData", PROFILE_TEMPLATE)

local Profiles: { [Player]: typeof(PlayerStore:StartSessionAsync()) } = {}

local ADMIN_COMMANDS = {
	["/corrupt"] = function(player: Player, profile)
		profile.Data.coins = 0
		profile.Data.inventory = {}
		print(`[Harness] Corrupted {player.Name}: coins=0, inventory wiped`)
	end,

	["/show"] = function(player: Player, profile)
		print(`[Harness] {player.Name} profile: {HttpService:JSONEncode(profile.Data)}`)
	end,

	["/save"] = function(player: Player, profile)
		profile:Save()
		print(`[Harness] Forced immediate save for {player.Name}`)
	end,
}

local function onChatted(player: Player, message: string)
	if player.UserId ~= ADMIN_USER_ID then
		return
	end

	local command = ADMIN_COMMANDS[string.lower(message)]
	if command == nil then
		return
	end

	local profile = Profiles[player]
	if profile == nil or not profile:IsActive() then
		warn(`[Harness] No active profile session for {player.Name}`)
		return
	end

	command(player, profile)
end

local function onPlayerAdded(player: Player)
	-- Player.Chatted fires for TextChatService default channels as well as legacy chat
	player.Chatted:Connect(function(message)
		onChatted(player, message)
	end)

	local profile = PlayerStore:StartSessionAsync(tostring(player.UserId), {
		Cancel = function()
			return player.Parent ~= Players
		end,
	})

	if profile == nil then
		player:Kick("Profile load failed. Please rejoin.")
		return
	end

	profile:AddUserId(player.UserId)
	profile:Reconcile()

	profile.OnSessionEnd:Connect(function()
		Profiles[player] = nil
		player:Kick("Profile session ended. Please rejoin.")
	end)

	if player.Parent ~= Players then
		profile:EndSession()
		return
	end

	Profiles[player] = profile
	profile.Data.joinCount += 1
	print(`[Harness] Session started for {player.Name}: {HttpService:JSONEncode(profile.Data)}`)
end

Players.PlayerRemoving:Connect(function(player)
	local profile = Profiles[player]
	if profile ~= nil then
		profile:EndSession()
	end
end)

-- Coin drip so data visibly changes between saves
task.spawn(function()
	while true do
		task.wait(60)
		for _, profile in Profiles do
			if profile:IsActive() then
				profile.Data.coins += COINS_PER_MINUTE
			end
		end
	end
end)

for _, player in Players:GetPlayers() do
	task.spawn(onPlayerAdded, player)
end
Players.PlayerAdded:Connect(onPlayerAdded)
