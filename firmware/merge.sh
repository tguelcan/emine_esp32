#!/bin/sh
# Joins the build output into one file that is written to address 0x0,
# and collects the parts the setup page writes one by one.
set -e
cd "$(dirname "$0")/build"
python -m esptool --chip esp32s3 merge_bin -o emine-esp32.bin --flash_mode dio --flash_size 8MB --flash_freq 80m \
	0x0 bootloader/bootloader.bin 0x8000 partition_table/partition-table.bin 0xd000 ota_data_initial.bin 0x10000 emine_esp32.bin
mkdir -p parts
cp bootloader/bootloader.bin partition_table/partition-table.bin ota_data_initial.bin emine_esp32.bin parts/
python -c "import json; print(json.load(open('project_description.json'))['project_version'])" > parts/version.txt
