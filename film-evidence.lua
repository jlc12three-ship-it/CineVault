local utils = require "mp.utils"

mp.register_event("file-loaded", function()
    local tags = {}
    for key, value in pairs(mp.get_property_native("metadata", {})) do
        if type(value) == "string" and #value <= 1024 then
            tags[key:lower():gsub("[ _-]", "")] = value
        end
    end
    print("CINEVAULT_TAGS=" .. utils.format_json({
        title = tags.title,
        date = tags.datereleased or tags.releasedate or tags.year or tags.date
    }))
end)
