idf_component_register(SRCS "main.c" "keys.c" "panel.c" "net.c" "improv.c" INCLUDE_DIRS "."
	REQUIRES esp_driver_gpio esp_driver_uart esp_timer esp_wifi esp_netif esp_event esp_http_client esp_app_format mbedtls nvs_flash json
	EMBED_FILES "setup.bin" "offline.bin")
